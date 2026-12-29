// Live reads (GET-1306, GET-1307). Reading on your own plan is each person's: whoever connected a
// runner has their new calls and email filed unread and read on their plan, through it; everyone
// else in the workspace reads on credits, as before (the last part of this job). This decides when: every few minutes, for each
// person with a runner online, it counts what waits with the readers' own selection (threadsToRead
// for email, the unread filed meetings) and starts a live read when anything does. The count is kept
// on the person's runners for Settings → AI subscription.
//
// It used to be the api's poll, deciding from an estimate (messages ÷ 1.64 less read markers), which
// came out 0 while an email sat unread and never went down. The readers' selection is what they read.

import { randomUUID } from 'node:crypto';
import { getSupabaseClient, OWN_BACKFILL_OPEN, readingOf, RUNNER_ONLINE_MS } from '@useroothq/core';

/** What a live read covers. Its readers skip what is read, so a wide window costs a lookup, not reads. */
export const LIVE_DAYS = 30;
/** At most one live read started per person this often. */
export const LIVE_EVERY_MS = 5 * 60_000;

/** One entry per person with a runner online and not paused. Pure. */
export function onlinePeople(runners, now = Date.now()) {
  const people = new Map();
  for (const r of runners ?? []) {
    const seen = Date.parse(r.last_seen_at);
    if (!Number.isFinite(seen) || now - seen > RUNNER_ONLINE_MS) continue;
    const key = `${r.workspace_id}:${r.user_id}`;
    const p = people.get(key) ?? { workspace_id: r.workspace_id, user_id: r.user_id, paused: true };
    // One machine able to read is enough.
    if (!(r.limited_until && Date.parse(r.limited_until) > now)) p.paused = false;
    people.set(key, p);
  }
  return [...people.values()];
}

/** What waits for this person: { email_thread, meeting }. */
export async function waitingFor(supabase, workspaceId, ownerUserId, { days = LIVE_DAYS, deps = {} } = {}) {
  const threads = deps.threadsToRead ?? (await import('./emailThreadsDaily.mjs')).threadsToRead;
  const meetings = deps.readFiledMeetings ?? (await import('./readFiledMeetings.mjs')).readFiledMeetings;
  const [email, met] = await Promise.all([
    threads(supabase, workspaceId, { days, ownerUserId }),
    meetings(supabase, workspaceId, { days, ownerUserId, dryRun: true }),
  ]);
  return { email_thread: email?.due?.length ?? 0, meeting: met?.total ?? 0 };
}

/** Start a live read for this person: an own-plan job that only reads, over the last LIVE_DAYS. */
export async function startLiveRead(supabase, workspaceId, ownerUserId, waiting, { now = Date.now } = {}) {
  const job_id = randomUUID();
  const at = new Date(now()).toISOString();
  const { error } = await supabase.from('contact_enrichment_jobs').insert({
    job_id, workspace_id: workspaceId, contacts: [], contact_ids: [], status: 'own_model_pending', phase: 'deep', window_days: LIVE_DAYS,
    state: { owner_user_id: ownerUserId, confirmed_window_days: LIVE_DAYS, confirm: 'yes', filed_only: true, live: true,
      read_plan: { ...waiting, call: 0 }, own_model: { owner_user_id: ownerUserId, started_at: at } },
  });
  if (error) throw error;
  return job_id;
}

const last = new Map();   // person → when this process last looked
const lastHosted = new Map();   // workspace → when the rest was last read
/** The rest of a workspace is read this often: the hosted email reader's own pace was hourly. */
export const HOSTED_EVERY_MS = 15 * 60_000;
let hostedRunning = false;

/**
 * The rest of an own-plan workspace (GET-1307): the conversations of everyone with no runner, read
 * on credits as before. The runner people's threads and calls are left out, for their runners.
 */
export async function readTheRest(supabase, workspaceId, runnerPeople, { deps = {} } = {}) {
  const { withHostedForTheRest } = await import('../lib/creditGate.mjs');
  const excludeOwners = new Set(runnerPeople);
  return withHostedForTheRest(async () => {
    const meetings = await (deps.readFiledMeetings ?? (await import('./readFiledMeetings.mjs')).readFiledMeetings)(supabase, workspaceId, { days: LIVE_DAYS, excludeOwners, concurrency: 1 });
    const email = await (deps.readWorkspace ?? (await import('./emailThreadsDaily.mjs')).readWorkspace)(supabase, workspaceId, { days: LIVE_DAYS, maxThreads: 100, excludeOwners });
    return { meetings, email };
  });
}

/** Everyone else in the own-plan workspaces, on credits, as before; the runner people's left out. */
async function readRestOf(supabase, ownPlan, runners, { now, deps }) {
  if (hostedRunning) return;
  hostedRunning = true;
  try {
    for (const ws of ownPlan) {
      if (now() - (lastHosted.get(ws) ?? 0) < HOSTED_EVERY_MS) continue;
      lastHosted.set(ws, now());
      const runnerPeople = [...new Set((runners ?? []).filter((r) => r.workspace_id === ws).map((r) => r.user_id))];
      await (deps.readTheRest ?? readTheRest)(supabase, ws, runnerPeople).catch((err) => console.warn(`[LIVE_READS] ${ws} the rest failed:`, err?.message || err));
    }
  } finally { hostedRunning = false; }
}

export async function runLiveReads({ supabase = getSupabaseClient(), now = Date.now, deps = {} } = {}) {
  const { data: runners, error } = await supabase.from('own_model_runners')
    .select('workspace_id, user_id, last_seen_at, limited_until').limit(5000);
  if (error) throw error;
  // A workspace whose last runner was removed reads on credits again (GET-1307).
  const { data: ownWss } = await supabase.from('workspaces').select('id, reading').eq('reading->>mode', 'own_plan');
  const withRunners = new Set((runners ?? []).map((r) => r.workspace_id));
  for (const w of ownWss ?? []) {
    if (withRunners.has(w.id)) continue;
    await supabase.from('workspaces').update({ reading: { mode: 'hosted', fallback_after_hours: null } }).eq('id', w.id).eq('reading->>mode', 'own_plan');
    console.log(`[LIVE_READS] ${w.id}: no runner left, reading on credits again`);
  }
  const ownPlan = new Set((ownWss ?? []).filter((w) => withRunners.has(w.id) && readingOf(w.reading).mode === 'own_plan').map((w) => w.id));
  // Not waited for: a long hosted read must not hold up the runners' live reads (tests wait).
  const rest = readRestOf(supabase, ownPlan, runners, { now, deps });
  if (deps.waitForRest) await rest;
  const people = onlinePeople(runners, now());
  if (!people.length) return { looked: 0, started: 0 };
  // People who turned reading on their plan off (GET-1356): counted, never started. Off stays off.
  const { data: offRows } = await supabase.from('workspace_members').select('workspace_id, user_id').eq('own_reading_off', true).limit(5000);
  const off = new Set((offRows ?? []).map((m) => `${m.workspace_id}:${m.user_id}`));
  let looked = 0, started = 0;
  for (const p of people.filter((x) => ownPlan.has(x.workspace_id))) {
    const key = `${p.workspace_id}:${p.user_id}`;
    if (now() - (last.get(key) ?? 0) < LIVE_EVERY_MS) continue;
    last.set(key, now());
    try {
      const { data: open } = await supabase.from('contact_enrichment_jobs').select('job_id')
        .eq('workspace_id', p.workspace_id).in('status', OWN_BACKFILL_OPEN)
        .eq('state->own_model->>owner_user_id', p.user_id).limit(1);
      if (open?.length) continue;   // a read is going (or paused, for the runner to pick up)
      const waiting = await (deps.waitingFor ?? waitingFor)(supabase, p.workspace_id, p.user_id);
      looked++;
      await supabase.from('own_model_runners').update({ waiting, waiting_at: new Date(now()).toISOString() })
        .eq('workspace_id', p.workspace_id).eq('user_id', p.user_id);
      if (p.paused || off.has(key) || waiting.email_thread + waiting.meeting <= 0) continue;
      await (deps.startLiveRead ?? startLiveRead)(supabase, p.workspace_id, p.user_id, waiting, { now });
      started++;
      console.log(`[LIVE_READS] ${p.workspace_id} ${p.user_id}: ${waiting.email_thread} email threads, ${waiting.meeting} meetings`);
    } catch (err) {
      console.warn(`[LIVE_READS] ${key} failed:`, err?.message || err);
    }
  }
  return { looked, started };
}

/** Tests only. */
export function _resetLiveReads() { last.clear(); lastHosted.clear(); hostedRunning = false; }
