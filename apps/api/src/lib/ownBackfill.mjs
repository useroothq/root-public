// A person's history, read on their own Claude or ChatGPT plan (GET-1085). This is the server half
// of `root backfill`: it starts the job and hands out the model calls the worker is waiting on.
// Nothing here decides what gets read; that stays in the worker's production read.

import { randomUUID } from 'node:crypto';
import { OWN_BACKFILL_OPEN, recordModelRun } from '@useroothq/core';
import { countHistoryToRead, historyFiledState } from './historyBackfill.mjs';
import { isNoCardTrial, planMayBackfill, notLiveReason, trialHasEnded } from './plans.mjs';
import { workspaceSyncMode } from './backfillStart.mjs';
import { loadCloud } from './cloud.mjs';

export const DEFAULT_DAYS = 180;
export const MAX_CONTACTS = 2000;
export const LEASE_MS = 10 * 60_000;
/** A call that looks things up with Root's tools (GET-1375) takes longer: the runner gives it 20 minutes. */
export const TOOL_LEASE_MS = 25 * 60_000;
export const leaseFor = (request) => (request?.tools ? TOOL_LEASE_MS : LEASE_MS);
export const MAX_CALLS = 8;

// Chosen by evals (35 cases, 2026-10-30), and sent from here so a new model needs no CLI release.
// A model joins this list only by matching the current pick on the same eval.
export const OWN_MODELS = {
  claude: { model: 'claude-haiku-5-5', effort: 'low' },
  codex: { model: 'gpt-6.1-sol', effort: 'low' },
};

/**
 * Why this subscription can't run a backfill, or null when it can: paid or comped, or on a trial
 * that hasn't ended. A hosted read waits for a payment on a trial (planMayBackfill); this one spends
 * nothing of ours, so a trial may run it. When a trial has ended is trialHasEnded's to say, the same
 * answer planIsLive and the worker get. Free waits for a paid plan, as it does for a hosted backfill. Pure.
 */
export function ownBackfillRefusal(subscription, now = Date.now()) {
  if (trialHasEnded(subscription, now)) return 'trial_ended';
  if (isNoCardTrial(subscription)) return null;
  if (planMayBackfill(subscription)) return null;
  return notLiveReason(subscription) ?? 'needs_plan';
}

/** This person's unfinished own-plan job, or null. */
async function openJob(supabase, workspaceId, ownerUserId) {
  // The live read of what's new (state.live) runs every few minutes and is never the history read:
  // taking it for one "resumed" the live read and the history read never started (GET-1352).
  const { data } = await supabase.from('contact_enrichment_jobs')
    .select('job_id, status, state').eq('workspace_id', workspaceId).in('status', OWN_BACKFILL_OPEN)
    .eq('state->own_model->>owner_user_id', ownerUserId).limit(20);
  const open = (data ?? []).find((j) => !j.state?.live);
  return open ? { job_id: open.job_id, status: open.status } : null;
}

async function accountsWithEmail(supabase, workspaceId) {
  const { data } = await supabase.from('contacts')
    .select('id, email, first_name, last_name, company, company_id, linkedin_url, linkedin_member_id')
    .eq('workspace_id', workspaceId).not('email', 'is', null).limit(MAX_CONTACTS);
  return (data ?? []).map(c => ({ ...c, email: String(c.email).toLowerCase().trim() }));
}

/** What a backfill would read for this person. Counts only; it reads and spends nothing. */
export async function ownBackfillEstimate(supabase, workspaceId, ownerUserId, { days = DEFAULT_DAYS, count = countHistoryToRead, slack = heldSlackUnread } = {}) {
  const contacts = await accountsWithEmail(supabase, workspaceId);
  const found = await count(supabase, workspaceId, contacts.map(c => c.email), { days, ownerUserId });
  const held = await slack(supabase, workspaceId, ownerUserId);
  return { days, counts: { ...found.counts, ...(held ? { slack: held } : {}) }, sources: found.sources ?? {} };
}

/**
 * This person's Slack DM history that waits for a backfill (GET-1087): the held conversations not
 * read yet. Cloud's, and only on a workspace that holds it; anything that fails is none.
 */
export async function heldSlackUnread(supabase, workspaceId, ownerUserId) {
  try {
    const counts = (await loadCloud())?.slackBackfill?.heldCounts;
    if (!counts || !await workspaceSyncMode(supabase, workspaceId)) return 0;
    const { total, read } = await counts(supabase, { workspaceId, ownerUserId });
    return Math.max(0, total - read);
  } catch { return 0; }
}

/**
 * Start this person's backfill, or pick up the one they left. Always their own connections.
 *
 * After a sync the job only reads (`filed_only`, GET-1087): no contact list, because nothing is
 * pulled or matched. While their sync runs there is nothing settled to read, so it says so and
 * starts nothing. With no sync behind it, or a window past the sync's twelve months, the job files
 * first, as it always did.
 */
/** How a backfill treats its relationship proposals (GET-1159): 'proceed' (default), 'yes' (accept them), 'wait' (confirm first). Pure. */
export const confirmModeOf = (v) => (v === 'wait' || v === 'yes' ? v : 'proceed');

export async function startOwnBackfill(supabase, workspaceId, ownerUserId, { days = DEFAULT_DAYS, confirm = 'proceed', estimate = ownBackfillEstimate } = {}) {
  const open = await openJob(supabase, workspaceId, ownerUserId);
  if (open) {
    // Whoever held these is gone: this is the same person starting again. They shouldn't wait out a lease.
    await supabase.from('own_model_calls').update({ status: 'pending', leased_until: null })
      .eq('job_id', open.job_id).eq('status', 'leased');
    if (open.status === 'paused_own_model') {
      await supabase.from('contact_enrichment_jobs')
        .update({ status: 'own_model_pending', paused_reason: null, paused_at: null, updated_at: new Date().toISOString() })
        .eq('job_id', open.job_id).eq('status', 'paused_own_model');
    }
    return { job_id: open.job_id, resumed: true };
  }
  const filed = await historyFiledState(supabase, workspaceId, { ownerUserId, days });
  if (filed === 'syncing') return { sync_running: true };
  const now = new Date().toISOString();
  const job_id = randomUUID();
  const contacts = filed === 'filed' ? [] : await accountsWithEmail(supabase, workspaceId);
  // What is in the window (GET-1208): the size of each phase until that phase lists what it reads,
  // so the top bar's percent is of the whole read from the start. Counts only; a miss is no plan.
  const plan = await estimate(supabase, workspaceId, ownerUserId, { days }).then(e => e?.counts ?? null, () => null);
  const { error } = await supabase.from('contact_enrichment_jobs').insert({
    job_id, workspace_id: workspaceId, contacts, contact_ids: contacts.map(c => c.id), status: 'own_model_pending',
    phase: 'deep', window_days: days,
    // Not `state.started_at`: that opens a backfill credit window, and reads on this person's own
    // plan aren't credits of any kind, while a teammate's reads meanwhile are still the month's.
    state: { owner_user_id: ownerUserId, confirmed_window_days: days, confirm: confirmModeOf(confirm), ...(filed === 'filed' ? { filed_only: true } : {}), ...(plan ? { read_plan: plan } : {}), own_model: { owner_user_id: ownerUserId, started_at: now } },
  });
  if (error) throw error;
  return { job_id, resumed: false };
}

/** Stop waiting for confirmations and read now (GET-1159). True when the job is this person's. */
export async function readNow(supabase, workspaceId, ownerUserId, jobId) {
  const job = await ownJob(supabase, workspaceId, ownerUserId, jobId);
  if (!job) return false;
  await supabase.from('contact_enrichment_jobs').update({ state: { ...(job.state ?? {}), read_now: true }, updated_at: new Date().toISOString() })
    .eq('job_id', jobId).eq('workspace_id', workspaceId);
  return true;
}

/** The job, if it is this person's. */
export async function ownJob(supabase, workspaceId, ownerUserId, jobId) {
  const { data } = await supabase.from('contact_enrichment_jobs')
    .select('job_id, status, error, state').eq('job_id', jobId).eq('workspace_id', workspaceId).maybeSingle();
  return data?.state?.own_model?.owner_user_id === ownerUserId ? data : null;
}

/** Lease the calls waiting on this person's CLI. A lease that ran out is handed out again. */
export async function leaseOwnCalls(supabase, jobId, opts = {}) {
  return leaseCalls(supabase, (q) => q.eq('job_id', jobId), opts);
}

/**
 * Lease every call waiting on this person, across their jobs (GET-1290): what `root runner` answers,
 * the live read's and a backfill's alike. Leases are taken one row at a time with a status check, so
 * a runner and a `root backfill` answering at once never get the same call.
 */
export async function leasePersonCalls(supabase, workspaceId, ownerUserId, opts = {}) {
  return leaseCalls(supabase, (q) => q.eq('workspace_id', workspaceId).eq('owner_user_id', ownerUserId), opts);
}

async function leaseCalls(supabase, scope, { limit = MAX_CALLS, now = Date.now, onlyAi = false } = {}) {
  const at = new Date(now()).toISOString();
  const open = () => scope(supabase.from('own_model_calls').select('id, status, feature, request'))
    .in('status', ['pending', 'leased']).or(`leased_until.is.null,leased_until.lt.${at}`);
  const max = Math.min(limit, MAX_CALLS);
  // A workflow's call first (GET-1374): a run is waiting on it, and a history read can queue
  // thousands. Before the migration there is no such column: the read fails and nothing goes first.
  let ahead = [];
  // A call the door is waiting on for a workspace that runs on Codex (GET-1740) goes first of all:
  // someone or something is holding for the answer right now.
  try {
    const { data: live } = await open().like('feature', 'ai:%').order('created_at', { ascending: true }).limit(max);
    ahead = live ?? [];
  } catch { /* none */ }
  // Reading off (GET-1356) still answers the door's calls when the workspace runs on Codex: nothing else
  // would. Only those, then.
  if (onlyAi) return lease(supabase, ahead.slice(0, max), now);
  try {
    const { data: first, error: firstErr } = ahead.length >= max ? { data: [], error: null } : await open().not('automation_run_id', 'is', null)
      .order('created_at', { ascending: true }).limit(max);
    if (!firstErr) ahead = [...ahead, ...(first ?? []).filter(r => !ahead.some(a => a.id === r.id))];
  } catch { /* no workflow calls to put first */ }
  const { data: rest } = ahead.length >= max ? { data: [] } : await open().order('created_at', { ascending: true }).limit(max);
  const rows = [...ahead, ...(rest ?? []).filter(r => !ahead.some(a => a.id === r.id))].slice(0, max);
  return lease(supabase, rows, now);
}

async function lease(supabase, rows, now) {
  const calls = [];
  for (const row of rows) {
    const { data: got } = await supabase.from('own_model_calls')
      .update({ status: 'leased', leased_until: new Date(now() + leaseFor(row.request)).toISOString() })
      .eq('id', row.id).eq('status', row.status).select('id').maybeSingle();
    if (got) calls.push({ id: row.id, feature: row.feature, ...row.request });
  }
  return calls;
}

/** Take an answer, once. Only the person whose call it is can answer it. */
export async function answerOwnCall(supabase, workspaceId, ownerUserId, callId, { answer, model = null, usage = null, error = null }, { now = Date.now } = {}) {
  const failed = !!error || typeof answer !== 'string';
  const { data } = await supabase.from('own_model_calls')
    .update(failed
      ? { status: 'failed', error: String(error ?? 'no answer').slice(0, 500) }
      : { status: 'done', answer, model, usage })
    .eq('id', callId).eq('workspace_id', workspaceId).eq('owner_user_id', ownerUserId).eq('status', 'leased')
    .select('id, feature, created_at').maybeSingle();
  if (data) await wakeWorkflowRun(supabase, callId, { now });
  if (data) await logRunnerRun(supabase, workspaceId, ownerUserId, data, { model, error: failed ? String(error ?? 'no answer') : null, now });
  return !!data;
}

/**
 * The run log (GET-1752): a call a runner answered, with the machine that did. The door's own Codex
 * calls ('ai:') are logged by the door, which times them; this is everything else the runner reads.
 * The time is from queued to answered. Logging never fails the answer.
 */
async function logRunnerRun(supabase, workspaceId, ownerUserId, call, { model, error, now }) {
  if (String(call.feature ?? '').startsWith('ai:')) return;
  try {
    const { data: runner } = await supabase.from('own_model_runners').select('host, agent')
      .eq('workspace_id', workspaceId).eq('user_id', ownerUserId).order('last_seen_at', { ascending: false }).limit(1).maybeSingle();
    const finished = now();
    const started = Date.parse(call.created_at) || finished;
    await recordModelRun(supabase, {
      workspace_id: workspaceId, feature: call.feature, ran_on: runner?.agent === 'claude' || runner?.agent === 'codex' ? runner.agent : 'runner',
      runner_host: runner?.host ?? null, model: model ?? null, status: error ? 'failed' : 'done', error: error ? error.slice(0, 500) : null,
      started_at: new Date(started).toISOString(), finished_at: new Date(finished).toISOString(), duration_ms: Math.max(0, finished - started),
    });
  } catch (e) {
    console.warn('[runner] logging the run failed:', e?.message || e);
  }
}

/**
 * A workflow run waiting on this call (GET-1374) is picked up on the worker's next minute: its
 * resume_at moves to now. Asked on its own, so a database before the migration answers as before.
 */
export async function wakeWorkflowRun(supabase, callId, { now = Date.now } = {}) {
  const { data: call, error } = await supabase.from('own_model_calls').select('automation_run_id').eq('id', callId).maybeSingle();
  if (error || !call?.automation_run_id) return false;
  const { error: upErr } = await supabase.from('agent_routine_runs').update({ resume_at: new Date(now()).toISOString() })
    .eq('id', call.automation_run_id).eq('status', 'waiting');
  if (upErr) console.warn('[runner] waking the workflow run failed:', upErr.message);
  return !upErr;
}
