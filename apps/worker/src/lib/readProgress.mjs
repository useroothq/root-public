// How far an own-plan backfill is (GET-1208), as state.read_progress on its job. The top bar's
// "Backfilling 34%" and its time left are read from this, so it only ever moves on work done.
//
// A backfill reads in phases, one after another: meetings, then Slack, then email. Each phase lists
// what it will read when it starts. Until it has, its total is the start's estimate (state.read_plan,
// what was in the window), which is the most it can be: listing only filters out. So:
//   done   conversations read (or failed) so far, across every run of this job
//   total  what each listed phase listed, plus the estimate for the phases still to come
// A run that stops and starts again lists only what is left, so each phase keeps what earlier runs
// did as its base. `percent` is the highest it has been: a total that turns out larger than its
// estimate lowers the share, never the number shown.
//
// For the time left the API needs the real rate of this run: `run_started_at` (its first count)
// and `run_done_start` (what was done before it). Time a person was away is never in it.

export const PHASES = ['meetings', 'slack', 'email'];

/** The estimate's counts, per phase. Pure. */
export function phasePlan(counts) {
  const n = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
  if (!counts || typeof counts !== 'object') return null;
  return { meetings: n(counts.meeting) + n(counts.call), slack: n(counts.slack), email: n(counts.email_thread) };
}

const sum = (phases, key) => PHASES.reduce((s, k) => s + (Number(phases?.[k]?.[key]) || 0), 0);

/** Out of 100, from phases; null when there is nothing to count. Pure. */
export function phasesPercent(phases) {
  const total = sum(phases, 'total');
  if (!(total > 0)) return null;
  return Math.floor((Math.min(sum(phases, 'done'), total) / total) * 100);
}

/**
 * The progress this run starts from: the last run's, or the estimate's. Without either there are
 * no phases, and the API shows no percent rather than a guess. Pure.
 */
export function startRunProgress(prev, plan) {
  const phases = {};
  const est = phasePlan(plan);
  for (const k of PHASES) {
    const p = prev?.phases?.[k];
    if (p) phases[k] = { done: Number(p.done) || 0, total: Math.max(Number(p.total) || 0, Number(p.done) || 0), ...(p.finished ? { finished: true } : {}) };
    else if (est) phases[k] = { done: 0, total: est[k] };
  }
  return {
    phases,
    percent: Number(prev?.percent) || 0,
    run_started_at: null,
    run_done_start: sum(phases, 'done'),
    base: Object.fromEntries(PHASES.map(k => [k, Number(phases[k]?.done) || 0])),
  };
}

/**
 * A phase's count `p` ({ done, total } of what THIS run listed) → the progress with it. A phase
 * nobody estimated (no plan) still counts once it lists. Pure: returns a new object.
 */
export function phaseProgress(rp, kind, p, now = new Date().toISOString()) {
  if (!PHASES.includes(kind) || !p) return rp;
  const base = rp.base?.[kind] ?? 0;
  const listed = Math.max(0, Number(p.total) || 0);
  const done = Math.min(listed, Math.max(0, Number(p.done) || 0));
  const phases = { ...rp.phases, [kind]: { done: base + done, total: base + listed } };
  const complete = PHASES.every(k => phases[k]);
  const pct = complete ? phasesPercent(phases) : null;
  return {
    ...rp,
    phases,
    // Monotonic: the most it has shown. 99 at most until the job is done; the API says done.
    percent: Math.min(99, Math.max(rp.percent || 0, pct ?? 0)),
    run_started_at: rp.run_started_at ?? now,
    updated_at: now,
  };
}

/** A phase that ended read everything it listed: its total is what it did. Pure. */
export function finishPhase(rp, kind, now = new Date().toISOString()) {
  const cur = rp.phases?.[kind] ?? { done: rp.base?.[kind] ?? 0, total: 0 };
  const phases = { ...rp.phases, [kind]: { done: cur.done, total: cur.done, finished: true } };
  const complete = PHASES.every(k => phases[k]);
  const pct = complete ? phasesPercent(phases) : null;
  return { ...rp, phases, percent: Math.min(99, Math.max(rp.percent || 0, pct ?? 0)), updated_at: now };
}

/** What goes in state.read_progress: everything but the run's private base. Pure. */
export const storedProgress = ({ base, ...rest }) => rest;

/**
 * The run's tracker: holds the progress and hands out the state patch to write with each count.
 * patch(kind, p) for a count, finish(kind) for a phase that ended.
 */
export function readProgressTracker(prev, plan, { now = () => new Date().toISOString() } = {}) {
  let rp = startRunProgress(prev, plan);
  return {
    patch(kind, p) { rp = phaseProgress(rp, kind, p, now()); return { read_progress: storedProgress(rp) }; },
    finish(kind) { rp = finishPhase(rp, kind, now()); return { read_progress: storedProgress(rp) }; },
    get current() { return storedProgress(rp); },
  };
}
