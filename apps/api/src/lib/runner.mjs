// A person's runner (GET-1289, GET-1293): `root runner`, signed in to their own Claude Code or Codex,
// answering every model call that waits on them. This is the server half. Each poll is a heartbeat,
// picks up a read the person left paused, and hands out the calls.
//
// What starts a live read is the worker (liveReads.mjs, GET-1306): every few minutes it counts what
// waits for each person with a runner online, with the readers' own selection, and starts an own-plan
// job marked `live` when anything does. In own-plan mode the hosted readers leave new conversations
// unread (creditGate.ownPlanHolds), so that is what reads them.
import { OWN_BACKFILL_OPEN, loadReading, runnerOnline, backfillDaysForSubscription, DEFAULT_BACKFILL_DAYS } from '@useroothq/core';
import { historyFiledState, SYNC_WINDOW_DAYS } from './historyBackfill.mjs';
import { billingEnabled } from './billingHooks.mjs';
import { leasePersonCalls } from './ownBackfill.mjs';
import { isSelfHosted } from './plans.mjs';

/** How often a poll asks whether this person has a history to keep current. */
export const LIVE_EVERY_MS = 10 * 60_000;
const AGENTS = new Set(['claude', 'codex']);
const PAUSE_REASONS = new Set(['limit', 'signed_out', 'outage']);

/** What a runner says about itself, cleaned. Null when it is not usable. Pure. */
export function runnerOf(body) {
  const agent = AGENTS.has(body?.agent) ? body.agent : null;
  const host = String(body?.host ?? '').trim().slice(0, 120);
  if (!agent || !host) return null;
  const limited = body?.limited_until ? Date.parse(body.limited_until) : NaN;
  const until = Number.isFinite(limited) ? new Date(limited).toISOString() : null;
  return {
    agent, host,
    version: body?.version ? String(body.version).slice(0, 40) : null,
    limited_until: until,
    // Why it is paused (GET-1303). An older runner sends none: a pause then reads as its limit.
    limit_reason: until ? (PAUSE_REASONS.has(body?.limit_reason) ? body.limit_reason : 'limit') : null,
    // What it reads on (GET-1310). An older runner sends none: it reads on its plan.
    auth: body?.auth === 'api_key' ? 'api_key' : 'plan',
    answered: Number.isInteger(body?.answered) && body.answered >= 0 ? body.answered : null,
  };
}

export async function recordHeartbeat(supabase, workspaceId, userId, runner, { now = Date.now } = {}) {
  const row = {
    workspace_id: workspaceId, user_id: userId, host: runner.host, agent: runner.agent, version: runner.version,
    last_seen_at: new Date(now()).toISOString(), limited_until: runner.limited_until, limit_reason: runner.limit_reason, auth: runner.auth ?? 'plan',
    ...(runner.answered != null ? { answered: runner.answered } : {}),
  };
  const { error } = await supabase.from('own_model_runners').upsert(row, { onConflict: 'workspace_id,user_id,host' });
  if (error) throw error;
}

/** This person's open own-plan job, or null. */
async function openJobOf(supabase, workspaceId, ownerUserId) {
  // Not the live read of what's new (state.live): it runs every few minutes, and taking it for the
  // history read meant the history read was never asked for (GET-1352).
  const { data } = await supabase.from('contact_enrichment_jobs')
    .select('job_id, status, state').eq('workspace_id', workspaceId).in('status', OWN_BACKFILL_OPEN)
    .eq('state->own_model->>owner_user_id', ownerUserId).order('created_at', { ascending: false }).limit(20);
  const jobs = data ?? [];
  // A live read paused while the runner was away is resumed here too (2026-11-17). Nothing else
  // resumed it: the worker's live reads skip a workspace while any own-plan job is open, paused
  // included, so one paused live read stopped every new email and call from being read.
  const pausedLive = jobs.find((j) => j.state?.live && j.status === 'paused_own_model');
  return jobs.find((j) => !j.state?.live) ?? pausedLive ?? null;
}

// Throttles the unread count per person, so an idle runner's polls cost a lookup, not a count.
const lastChecked = new Map();

/**
 * Keep this person's reading going: pick up a job the person left (the runner is back), or start a
 * live read when the workspace reads on own plans and something new is filed unread. Returns what
 * it did: { job_id, resumed } | { job_id, running } | { needs_backfill: true } | { waiting_for_sync: true } | null.
 */
export async function ensureReading(supabase, workspaceId, ownerUserId, { now = Date.now, filed = historyFiledState, synced = lastSyncDone, wanted = historyDaysOf } = {}) {
  const open = await openJobOf(supabase, workspaceId, ownerUserId);
  if (open) {
    if (open.status === 'paused_own_model') {
      await supabase.from('contact_enrichment_jobs')
        .update({ status: 'own_model_pending', paused_reason: null, paused_at: null, updated_at: new Date(now()).toISOString() })
        .eq('job_id', open.job_id).eq('status', 'paused_own_model');
      return { job_id: open.job_id, resumed: true };
    }
    return { job_id: open.job_id, running: true };
  }
  // Live reads are the worker's (liveReads.mjs, GET-1306): it counts what waits with the readers' own
  // selection. Here only whether this person has a history to keep current at all.
  const { reading } = await loadReading(supabase, workspaceId);
  if (reading.mode !== 'own_plan') return null;
  const key = `${workspaceId}:${ownerUserId}`;
  if (now() - (lastChecked.get(key) ?? 0) < LIVE_EVERY_MS) return null;
  lastChecked.set(key, now());
  if (lastChecked.size > 5000) lastChecked.clear();
  // The history read on this person's plan (GET-1307, GET-1337), over the workspace's Historical
  // backfill. It waits for a running sync: reading before the sync has filed reads nothing. It starts
  // once the sync is done, and again after each later sync (a new inbox or notetaker connected); its
  // readers skip what is read, so a second read only reads what is new. Raising the setting past
  // what the last read covered reads the extra months (GET-1339).
  const state = await filed(supabase, workspaceId, { ownerUserId });
  if (state === 'syncing') return { waiting_for_sync: true };
  const [read, syncedAt, wantDays] = await Promise.all([lastHistoryRead(supabase, workspaceId, ownerUserId), synced(supabase, workspaceId, ownerUserId), wanted(supabase, workspaceId)]);
  return historyReadDue({ readAt: read?.at ?? null, readDays: read?.days ?? null, syncedAt, wantDays }) ? { needs_backfill: true } : null;
}

/**
 * Whether the history read is due: never read, a sync finished after the last read began, or the
 * workspace now wants further back than the last read went. Pure.
 */
export function historyReadDue({ readAt, syncedAt, readDays = null, wantDays = null }) {
  if (!readAt) return true;
  if (wantDays && readDays && wantDays > readDays) return true;
  return !!syncedAt && Date.parse(syncedAt) > Date.parse(readAt);
}

/**
 * How far back the workspace's history read goes: the plan's window (GET-1796), not a choice. The
 * trial and Starter read 90 days, Team 180. Where billing is off (self-host, an open-source build)
 * there is no plan to pay for it, so it reads as far as the sync files: 365 days.
 * workspaces.history_days (GET-1328) is no longer read.
 */
export async function historyDaysOf(supabase, workspaceId, { unlimited = isSelfHosted() || !billingEnabled() } = {}) {
  if (unlimited) return SYNC_WINDOW_DAYS;
  try {
    const { data: ws } = await supabase.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
    if (!ws?.team_id) return DEFAULT_BACKFILL_DAYS;
    const { data: sub } = await supabase.from('subscriptions').select('*').eq('team_id', ws.team_id).maybeSingle();
    return backfillDaysForSubscription(sub);
  } catch {
    return DEFAULT_BACKFILL_DAYS;
  }
}

/** This person's last finished history read (a live read is not one): { at, days }, or null. */
async function lastHistoryRead(supabase, workspaceId, ownerUserId) {
  const { data } = await supabase.from('contact_enrichment_jobs').select('job_id, created_at, window_days, state')
    .eq('workspace_id', workspaceId).eq('status', 'done').eq('state->own_model->>owner_user_id', ownerUserId)
    // Live reads filtered in the query, not after it: they run every few minutes, so twenty of them
    // pushed the history read out of a plain "last 20", and a new history read (and report) started
    // every few hours (2026-11-19).
    .or('state->>live.is.null,state->>live.neq.true')
    .order('created_at', { ascending: false }).limit(20);
  const read = (data ?? []).find((j) => !j.state?.live);
  if (!read) return null;
  return { at: read.created_at ?? read.state?.own_model?.started_at ?? new Date(0).toISOString(), days: Number(read.window_days) || null };
}

/** When the last sync covering this person finished (theirs, or a workspace-wide one), or null. */
export async function lastSyncDone(supabase, workspaceId, ownerUserId) {
  const { data } = await supabase.from('contact_enrichment_jobs').select('updated_at, owner:state->>owner_user_id')
    .eq('workspace_id', workspaceId).eq('state->>sync_only', 'true').eq('status', 'done')
    .order('updated_at', { ascending: false }).limit(50);
  return (data ?? []).find((j) => !j.owner || j.owner === ownerUserId)?.updated_at ?? null;
}

/**
 * Whoever installs a runner wants reading on their own plan (GET-1301), so a runner checking in
 * switches its workspace to own-plan reading. Only from hosted: a fallback someone set stays.
 */
export async function adoptOwnPlan(supabase, workspaceId) {
  const { error } = await supabase.from('workspaces').update({ reading: { mode: 'own_plan', fallback_after_hours: null } })
    .eq('id', workspaceId).eq('reading->>mode', 'hosted');
  if (error) throw error;
}

/**
 * A self-hosted Root with a Codex runner runs all of its AI on it (GET-1743): connecting Codex in
 * Settings → AI is the choice, there is no second switch. Only from 'ours', and only on self-host:
 * on Cloud the admin's "A connected subscription" choice sets it (PUT /api/reading/ai).
 */
export async function adoptCodex(supabase, workspaceId, runner, { selfHosted = isSelfHosted() } = {}) {
  if (!selfHosted || runner?.agent !== 'codex') return false;
  const { error } = await supabase.from('workspaces').update({ ai_runs_on: 'codex' }).eq('id', workspaceId).eq('ai_runs_on', 'ours');
  return !error;
}

/**
 * The last runner of the agent the workspace runs on gone: its AI goes back to our models, so nothing
 * waits on nobody (GET-1743). Codex or Claude, whichever was chosen (GET-1862).
 */
export async function settleAiRunsOn(supabase, workspaceId) {
  const { data: ws } = await supabase.from('workspaces').select('ai_runs_on').eq('id', workspaceId).maybeSingle();
  const agent = ws?.ai_runs_on;
  if (agent !== 'codex' && agent !== 'claude') return false;
  const { data } = await supabase.from('own_model_runners').select('id').eq('workspace_id', workspaceId).eq('agent', agent).limit(1);
  if (data?.length) return false;
  const { error } = await supabase.from('workspaces').update({ ai_runs_on: 'ours' }).eq('id', workspaceId).eq('ai_runs_on', agent);
  return !error;
}

/** The longest a poll is held open waiting for calls, and how often it looks meanwhile. */
export const MAX_WAIT_MS = 50_000;
export const LOOK_EVERY_MS = 2_000;

/**
 * One poll: heartbeat, keep reading going, and the calls to answer. With `waitMs` (GET-1307) it is
 * held open until a call is there or the time is up, so an idle runner checks in about once a
 * minute and still picks up a new call within seconds.
 */
export async function runnerPoll(supabase, workspaceId, userId, runner, { limit, waitMs = 0, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), ensure = ensureReading, adopt = adoptOwnPlan } = {}) {
  await recordHeartbeat(supabase, workspaceId, userId, runner, { now });
  // Removed in the app (GET-1356): this machine uninstalls itself. Off: it takes nothing, and the
  // poll is held as long as an idle one, so a runner from before this keeps its usual pace.
  const [removing, off] = await Promise.all([removeRequested(supabase, workspaceId, userId, runner.host), readingOffFor(supabase, workspaceId, userId)]);
  if (removing || off) {
    // Reading off still answers the calls the workspace's AI waits on when it runs on Codex (GET-1740).
    if (!removing && limit !== 0) {
      const ai = await leasePersonCalls(supabase, workspaceId, userId, { limit, now, onlyAi: true }).catch(() => []);
      if (ai.length) return { calls: ai, needs_backfill: false, reading: null, reading_off: true };
      await sleep(Math.min(Math.max(0, Number(waitMs) || 0), MAX_WAIT_MS));
    }
    return { calls: [], needs_backfill: false, reading: null, ...(removing ? { uninstall: true } : { reading_off: true }) };
  }
  await adopt(supabase, workspaceId).catch((err) => console.warn('[RUNNER] switching to own-plan reading failed:', err?.message || err));
  await adoptCodex(supabase, workspaceId, runner).catch((err) => console.warn('[RUNNER] switching AI to Codex failed:', err?.message || err));
  const started = await ensure(supabase, workspaceId, userId, { now }).catch((err) => {
    console.warn('[RUNNER] keeping the reading going failed:', err?.message || err);
    return null;
  });
  // A runner at its plan's limit takes nothing: the calls wait for it, or for another of the person's machines.
  const limited = runner.limited_until && Date.parse(runner.limited_until) > now();
  let calls = limited || limit === 0 ? [] : await leasePersonCalls(supabase, workspaceId, userId, { limit, now });
  const until = now() + Math.min(Math.max(0, Number(waitMs) || 0), MAX_WAIT_MS);
  while (!calls.length && !limited && limit !== 0 && now() < until) {
    await sleep(LOOK_EVERY_MS);
    calls = await leasePersonCalls(supabase, workspaceId, userId, { limit, now });
  }
  const { data: job } = await supabase.from('contact_enrichment_jobs')
    .select('job_id, status, state').eq('workspace_id', workspaceId).in('status', OWN_BACKFILL_OPEN)
    .eq('state->own_model->>owner_user_id', userId).order('created_at', { ascending: false }).limit(1).maybeSingle();
  // How far back the runner's history read goes: the plan's window (GET-1796).
  let backfillDays = null;
  if (started?.needs_backfill) backfillDays = await historyDaysOf(supabase, workspaceId);
  return {
    calls,
    needs_backfill: !!started?.needs_backfill,
    ...(started?.waiting_for_sync ? { waiting_for_sync: true } : {}),
    ...(backfillDays ? { backfill_days: backfillDays } : {}),
    reading: job ? { job_id: job.job_id, status: job.status, live: !!job.state?.live, ...(job.state?.reading ?? {}) } : null,
  };
}

/** What Settings → AI subscription shows: the mode, each runner, and what waits to be read. */
/** This person's waiting count: the newest one the worker kept on their runners. Pure. */
export function waitingOf(rows, userId) {
  const mine = (rows ?? []).filter((r) => r.user_id === userId && r.waiting && r.waiting_at)
    .sort((a, b) => Date.parse(b.waiting_at) - Date.parse(a.waiting_at))[0];
  return { email_thread: Number(mine?.waiting?.email_thread) || 0, meeting: Number(mine?.waiting?.meeting) || 0 };
}

export async function readingStatus(supabase, workspaceId, userId, { now = Date.now } = {}) {
  const { reading } = await loadReading(supabase, workspaceId);
  const { data: rows } = await supabase.from('own_model_runners')
    .select('id, user_id, host, agent, version, auth, last_seen_at, limited_until, limit_reason, answered, waiting, waiting_at, remove_requested_at')
    .eq('workspace_id', workspaceId).order('last_seen_at', { ascending: false }).limit(50);
  const runners = (rows ?? []).map((r) => ({
    id: r.id, mine: r.user_id === userId, host: r.host, agent: r.agent, version: r.version, auth: r.auth ?? 'plan',
    last_seen_at: r.last_seen_at, online: runnerOnline(r.last_seen_at, now()),
    limited_until: r.limited_until && Date.parse(r.limited_until) > now() ? r.limited_until : null,
    limit_reason: r.limited_until && Date.parse(r.limited_until) > now() ? (r.limit_reason ?? 'limit') : null,
    answered: r.answered ?? 0,
    removing: !!r.remove_requested_at,
  }));
  const { data: lastRead } = await supabase.from('contact_enrichment_jobs')
    .select('updated_at').eq('workspace_id', workspaceId).eq('state->own_model->>owner_user_id', userId).eq('status', 'done')
    .order('updated_at', { ascending: false }).limit(1).maybeSingle();
  return {
    reading,
    reading_off: await readingOffFor(supabase, workspaceId, userId),
    runners,
    // Counted by the worker with the readers' own selection (GET-1306), newest count of this person's runners.
    unread: waitingOf(rows, userId),
    last_read_at: lastRead?.updated_at ?? null,
  };
}

/** `root runner uninstall` (GET-1307): this machine stops reading for its person. */
export async function removeRunnerByHost(supabase, workspaceId, userId, host) {
  const { data } = await supabase.from('own_model_runners').delete()
    .eq('workspace_id', workspaceId).eq('user_id', userId).eq('host', String(host ?? '')).select('id');
  await settleAiRunsOn(supabase, workspaceId).catch(() => {});
  return (data ?? []).length;
}

/**
 * Remove one of your runners from the app. Offline: forgotten at once. Online (GET-1356): marked,
 * and on its next poll it uninstalls itself and leaves, so it can't come back at the next login.
 * Returns 'removed' | 'removing' | null (not yours, or gone).
 */
export async function removeRunner(supabase, workspaceId, userId, runnerId, { now = Date.now } = {}) {
  const { data: row } = await supabase.from('own_model_runners').select('id, last_seen_at')
    .eq('id', runnerId).eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  if (!row) return null;
  if (!runnerOnline(row.last_seen_at, now())) {
    await supabase.from('own_model_runners').delete().eq('id', row.id);
    await settleAiRunsOn(supabase, workspaceId).catch(() => {});
    return 'removed';
  }
  const { error } = await supabase.from('own_model_runners').update({ remove_requested_at: new Date(now()).toISOString() }).eq('id', row.id);
  if (error) throw error;
  return 'removing';
}

async function removeRequested(supabase, workspaceId, userId, host) {
  const { data } = await supabase.from('own_model_runners').select('remove_requested_at')
    .eq('workspace_id', workspaceId).eq('user_id', userId).eq('host', host).maybeSingle();
  return !!data?.remove_requested_at;
}

/** Whether this person turned reading on their plan off (GET-1356). */
export async function readingOffFor(supabase, workspaceId, userId) {
  const { data } = await supabase.from('workspace_members').select('own_reading_off')
    .eq('workspace_id', workspaceId).eq('user_id', userId).maybeSingle();
  return !!data?.own_reading_off;
}

/** Turn reading on this person's plan off or on (GET-1356). Off stays off: no hosted read takes over. */
export async function setReadingOff(supabase, workspaceId, userId, off) {
  const { error } = await supabase.from('workspace_members').update({ own_reading_off: !!off })
    .eq('workspace_id', workspaceId).eq('user_id', userId);
  if (error) throw error;
}
