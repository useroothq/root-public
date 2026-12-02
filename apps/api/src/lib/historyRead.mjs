// Has this person's history been read since their sync (GET-1205)? The top bar keeps its Sync done
// button until it has. A read is either `root backfill` on their own plan (state.own_model, always
// theirs, founder or member) or one we run (paid or confirmed), which is the seat's: the workspace's
// for a founder, the member's own for a member. A read from before the latest sync finished does
// not cover what that sync brought in, so it does not count.

import { SIGNAL_CATEGORIES } from './intelligenceReport.mjs';

const ENDED = new Set(['failed', 'cancelled', 'canceled', 'stopped', 'error']);

/**
 * 'running' | 'paused' | 'done' | 'none'. Paused is an own-plan read nobody is answering: it waits
 * for the next `root backfill`, so it has not run. Pure.
 *
 * jobs: { status, done, created_at, owner (state.owner_user_id), own_owner (state.own_model.owner_user_id) }
 */
function mineOf(jobs, { userId = null, ownerUserId = null, since = null } = {}) {
  const after = since ? Date.parse(since) : NaN;
  return (jobs ?? []).filter((j) => {
    if (j.own_owner ? j.own_owner !== userId : (j.owner ?? null) !== ownerUserId) return false;
    if (ENDED.has(j.status) || j.status === 'paused_awaiting_confirmation') return false;
    return Number.isNaN(after) || !(Date.parse(j.created_at) < after);
  });
}
const isDone = (j) => j.done === true || j.status === 'done';
const isRunning = (j) => !isDone(j) && j.status !== 'paused_own_model';

export function historyReadState(jobs, opts = {}) {
  const mine = mineOf(jobs, opts);
  if (mine.some(isRunning)) return 'running';
  if (mine.some(isDone)) return 'done';
  if (mine.some((j) => j.status === 'paused_own_model')) return 'paused';
  return 'none';
}

// ── Backfill progress and the report it ends with (GET-1208) ─────────────────────────────────────

const PHASES = ['meetings', 'slack', 'email'];
/** The time left shows once the run has read this share of the whole, or run this long. */
export const ETA_MIN_SHARE = 0.02;
export const ETA_MIN_MS = 5 * 60_000;
/** A run with no new count for this long may be stuck or gone: no time left, rather than a stale one. */
export const ETA_STALE_MS = 10 * 60_000;
/** A finished backfill offers its report for this long, until it has been opened. */
export const REPORT_OFFER_DAYS = 14;

/**
 * Seconds left at the rate THIS run has read: what it read over the time since its first count.
 * Null until there is enough of it to go on (ETA_MIN_SHARE of the whole, or ETA_MIN_MS), and when
 * the last count is stale. Never a timer: no reads, no estimate. Pure.
 */
export function etaSeconds({ done, total, runDoneStart = 0, runStartedAt = null, updatedAt = null, now = Date.now() }) {
  const start = Date.parse(runStartedAt ?? '');
  if (!(total > 0) || Number.isNaN(start)) return null;
  const last = Date.parse(updatedAt ?? '');
  if (!Number.isNaN(last) && now - last > ETA_STALE_MS) return null;
  const read = done - (Number(runDoneStart) || 0);
  const elapsed = now - start;
  if (!(read > 0) || !(elapsed > 0)) return null;
  if (read / total < ETA_MIN_SHARE && elapsed < ETA_MIN_MS) return null;
  const left = Math.max(0, total - done);
  return Math.round(left / (read / elapsed) / 1000);
}

/**
 * What the Backfilling button shows, from the job's state.read_progress (the worker's count):
 * { percent, done, total, unit, eta_seconds }. percent is null until every phase has a size, and
 * 99 at most: done is the job's to say. Null when the job has counted nothing. Pure.
 */
export function backfillProgress(rp, { status = null, now = Date.now() } = {}) {
  const phases = rp?.phases;
  if (!phases || typeof phases !== 'object') return null;
  const listed = PHASES.filter((k) => phases[k]);
  if (!listed.length) return null;
  const n = (v) => Math.max(0, Number(v) || 0);
  const done = listed.reduce((s, k) => s + n(phases[k].done), 0);
  const total = Math.max(done, listed.reduce((s, k) => s + n(phases[k].total), 0));
  const sized = listed.length === PHASES.length && total > 0;
  const percent = sized ? Math.min(99, Math.max(n(rp.percent), Math.floor((done / total) * 100))) : null;
  const running = status === 'own_model_running';
  return {
    percent, done, total: sized ? total : null, unit: 'conversations',
    eta_seconds: running && sized ? etaSeconds({ done, total, runDoneStart: rp.run_done_start, runStartedAt: rp.run_started_at, updatedAt: rp.updated_at, now }) : null,
  };
}

/** The own-plan read of this person's that is running now, or null: the one whose progress and counts show. Pure. */
export function runningOwnRead(jobs, opts = {}) {
  if (historyReadState(jobs, opts) !== 'running') return null;
  return mineOf(jobs, opts).find((j) => isRunning(j) && j.own_owner) ?? null;
}

/**
 * history_read for the checklist: the state, how far a running own-plan read is, and the report
 * of a finished one until it has been opened. A read we ran (not on the person's plan) has no
 * report: the report is what their own model read for them. Pure.
 */
export function historyReadDetail(jobs, opts = {}, now = Date.now()) {
  const mine = mineOf(jobs, opts);
  const state = historyReadState(jobs, opts);
  const running = runningOwnRead(jobs, opts);
  const finished = state === 'done' ? mine.find(isDone) : null;
  const recent = finished && finished.own_owner && now - Date.parse(finished.updated_at ?? finished.created_at) < REPORT_OFFER_DAYS * 86_400_000;
  return {
    state,
    progress: running ? backfillProgress(running.read_progress, { status: running.status, now }) : null,
    // The backfill report (GET-1340) is a private report under Artifacts once the read wrote one.
    report: recent ? { job_id: finished.job_id, seen: !!finished.report_seen_at, artifact_id: finished.report_artifact_id ?? null } : null,
  };
}

// ── What the running backfill has filed so far (GET-1211) ────────────────────────────────────────
// The Backfilling pop-up's three counts, like Syncing's Accounts, People, Conversations:
//   facts        intel claims (note.*) filed inside this person's own-plan read: saveNote stamps
//                metadata.own_model, and metadata.own_owner_user_id since GET-1211
//   signals      the buying and expansion signals among them (the report's signal categories)
//   commitments  open tasks (action_item.*) filed inside the read: stamped own_model and
//                own_owner_user_id since GET-1211, so a task filed before that is not counted
// All since the job was created, current (not retired), and cheap: three head counts, cached.

export const COUNTS_TTL_MS = 30_000;

/** { facts, signals, commitments } as whole numbers, or null when any count is missing: the row shows all three or none. Pure. */
export function shapeReadCounts(raw) {
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null);
  const facts = n(raw?.facts), signals = n(raw?.signals), commitments = n(raw?.commitments);
  if (facts == null || signals == null || commitments == null) return null;
  return { facts, signals: Math.min(signals, facts), commitments };
}

const countOf = async (q) => { const { count, error } = await q; return error ? null : count; };

/** The three counts for a running own-plan read (job: { job_id, created_at, own_owner }). Null when it cannot say. */
export async function readCounts(supabase, workspaceId, job) {
  const owner = job?.own_owner;
  const since = job?.created_at;
  if (!owner || !since) return null;
  const facts = () => supabase.from('claims').select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId).like('property', 'note.%').is('invalid_at', null)
    .eq('value->metadata->>own_model', 'true').gte('computed_at', since)
    // Before GET-1211 a fact said own_model but not whose: kept, as the read running then.
    .or(`value->metadata->>own_owner_user_id.eq.${owner},value->metadata->>own_owner_user_id.is.null`);
  const [f, sig, com] = await Promise.all([
    countOf(facts()),
    countOf(facts().in('value->>category', SIGNAL_CATEGORIES)),
    countOf(supabase.from('claims').select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId).like('property', 'action_item.%').is('invalid_at', null)
      .eq('value->>own_owner_user_id', owner).gte('computed_at', since)
      .or('value->>status.is.null,value->>status.eq.open')),
  ]);
  return shapeReadCounts({ facts: f, signals: sig, commitments: com });
}

// The checklist is polled every few seconds while the button shows: count at most every 30 seconds per job.
const countsCache = new Map();
export async function cachedReadCounts(supabase, workspaceId, job, { now = Date.now(), count = readCounts } = {}) {
  const hit = countsCache.get(job?.job_id);
  if (hit && now - hit.at < COUNTS_TTL_MS) return hit.counts;
  const counts = await count(supabase, workspaceId, job).catch(() => null);
  if (counts) {
    if (countsCache.size > 500) countsCache.clear();
    countsCache.set(job.job_id, { at: now, counts });
  }
  return counts ?? hit?.counts ?? null;
}

/** The reads that could be this person's, newest first. Not the sync itself. */
export async function historyReadJobs(supabase, workspaceId) {
  const { data } = await supabase.from('contact_enrichment_jobs')
    .select('job_id, status, done, created_at, updated_at, owner:state->>owner_user_id, own_owner:state->own_model->>owner_user_id, read_progress:state->read_progress, report_seen_at:state->>report_seen_at, report_artifact_id:state->>report_artifact_id')
    // Not a runner's live read either (GET-1289): that is the day's mail, not history.
    .eq('workspace_id', workspaceId).is('state->>sync_only', null).is('state->>live', null)
    .order('created_at', { ascending: false }).limit(50);
  return data ?? [];
}
