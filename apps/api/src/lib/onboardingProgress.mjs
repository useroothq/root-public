// Where onboarding stands, one answer for every agent and the app (GET-1865).
//
// Onboarding is three outcomes, in order: the GTM Brain (the foundation), the GTM audit, the roadmap.
// Each has its own state, so a session in another chat, agent or device resumes where the last one
// stopped instead of starting over. Connecting email, note-takers or a CRM sync is NOT onboarding:
// that is the Team trial's job, offered after onboarding is done (GET-1871).
//
// What is stored (workspaces.onboarding_progress, jsonb): only what cannot be read from the work
// itself. The Brain's state comes from its setup run, the audit's and the roadmap's from the saved
// readings. Stored are the steps the user chose to skip for now, and the moment onboarding was first
// done (what the Team trial pop-up and the funnel read):
//
//   { deferred: { audit?: { at, by }, roadmap?: { at, by } }, done_at?: iso, legacy?: true }
//
// Workspaces set up before this existed were stamped done by the migration (legacy: true), so they
// are never sent back through onboarding.

/** The three outcomes, in order. */
export const ONBOARDING_STEP_IDS = ['foundation', 'audit', 'roadmap'];

/** The steps a user may skip for now (no CRM access, not the right moment). The Brain is the free result: never skipped. */
export const DEFERRABLE_STEPS = ['audit', 'roadmap'];

/** States a step can be in. `unknown`: it could not be read (an older build, a failed read). */
export const STEP_STATES = ['not_started', 'in_progress', 'waiting_for_input', 'deferred', 'complete', 'unknown'];

// A step in one of these no longer holds onboarding up.
const SETTLED = new Set(['complete', 'deferred', 'unknown']);

/** The stored progress, cleaned: anything malformed reads as nothing stored. Pure. */
export function readProgress(raw) {
  const p = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const deferred = {};
  for (const id of DEFERRABLE_STEPS) {
    const d = p.deferred?.[id];
    if (d && typeof d === 'object' && typeof d.at === 'string') deferred[id] = { at: d.at, by: typeof d.by === 'string' ? d.by : null };
  }
  return {
    deferred,
    done_at: typeof p.done_at === 'string' ? p.done_at : null,
    legacy: p.legacy === true,
  };
}

/**
 * Where onboarding stands. Pure.
 *
 * @param setup     whoami's setup block: { has_icp, brain: { setup }, audit_readings, audit_roadmaps,
 *                  crm_connected, sync, email_connected, notetaker_connected }
 * @param progress  workspaces.onboarding_progress as stored (or undefined when it could not be read)
 * @returns { steps: [{ id, state, deferred_at? , because? }], next, done, done_at, legacy }
 *          `next`: the id of the first step still to do, or null. `done`: the three are complete or
 *          skipped (or onboarding was already done once: it never un-finishes).
 */
export function onboardingProgress(setup = {}, progress = undefined) {
  const s = setup ?? {};
  const p = readProgress(progress);

  const foundation = foundationState(s);
  const audit = s.audit_readings == null ? 'unknown'
    : Number(s.audit_readings) > 0 ? 'complete'
    : p.deferred.audit ? 'deferred'
    : 'not_started';
  // The roadmap is built on the audit's evidence. With the audit skipped and no other data to build
  // it on, it waits with it: skipped too, because of the audit.
  const noEvidence = audit === 'deferred' && !hasOtherEvidence(s);
  const roadmap = s.audit_roadmaps == null ? 'unknown'
    : Number(s.audit_roadmaps) > 0 ? 'complete'
    : p.deferred.roadmap || noEvidence ? 'deferred'
    : 'not_started';

  const steps = [
    { id: 'foundation', state: foundation },
    { id: 'audit', state: audit, ...(audit === 'deferred' ? { deferred_at: p.deferred.audit.at } : {}) },
    {
      id: 'roadmap', state: roadmap,
      ...(roadmap === 'deferred' && p.deferred.roadmap ? { deferred_at: p.deferred.roadmap.at } : {}),
      ...(roadmap === 'deferred' && !p.deferred.roadmap ? { because: 'audit_deferred' } : {}),
    },
  ];
  // The Brain must be known to be done: a failed read never finishes onboarding.
  const allSettled = foundation === 'complete' && SETTLED.has(audit) && SETTLED.has(roadmap);
  const done = !!p.done_at || allSettled;
  const next = steps.find((st) => !SETTLED.has(st.state))?.id ?? null;
  return { steps, next, done, done_at: p.done_at, legacy: p.legacy };
}

/** The Brain: done when a setup run finished, or (workspaces older than setup runs) an ICP exists. Pure. */
function foundationState(s) {
  if (s.brain?.setup === 'done' || s.has_icp === true) return 'complete';
  const run = s.brain?.setup;
  if (run === 'running' || run === 'queued') return 'in_progress';
  if (run === 'waiting') return 'waiting_for_input';   // a step waits for the user to confirm
  if (run === undefined && s.brain === undefined) return 'unknown';
  return 'not_started';
}

/** Data the roadmap could be built on without an audit: a synced CRM, email or a note-taker. Pure. */
function hasOtherEvidence(s) {
  const crmSynced = Boolean(s.crm_connected && (s.sync?.state === 'done' || Number(s.sync?.counts?.accounts ?? 0) > 0));
  return crmSynced || !!s.email_connected || !!s.notetaker_connected;
}

/**
 * The stored progress after skipping or resuming a step. Pure; the caller writes it.
 * -> the new progress, or throws { code: 'not_deferrable' } for a step that can't be skipped.
 */
export function withDeferral(raw, { defer = null, resume = null, by = null, now = new Date().toISOString() } = {}) {
  const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const deferred = { ...(base.deferred && typeof base.deferred === 'object' ? base.deferred : {}) };
  for (const id of [defer, resume].filter(Boolean)) {
    if (!DEFERRABLE_STEPS.includes(id)) throw Object.assign(new Error(`${id} cannot be skipped`), { code: 'not_deferrable' });
  }
  // Skipping again keeps the first time: a retry is not a new decision.
  if (defer && !deferred[defer]) deferred[defer] = { at: now, by };
  if (resume) delete deferred[resume];
  return { ...base, deferred };
}

/**
 * Stamp the first time onboarding is done, once. Best-effort: whoami must not fail over it.
 * Never overwrites an existing done_at (a later re-run is not a second onboarding).
 */
export async function stampOnboardingDone(supabase, workspaceId, raw, now = new Date().toISOString()) {
  if (!workspaceId || readProgress(raw).done_at) return false;
  try {
    const base = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
    const { data, error } = await supabase.from('workspaces')
      .update({ onboarding_progress: { ...base, done_at: now } })
      .eq('id', workspaceId).is('onboarding_progress->>done_at', null)
      .select('id');
    if (error) { console.error('[ONBOARDING_PROGRESS] stamp failed:', error.message); return false; }
    return (data ?? []).length > 0;
  } catch (e) {
    console.error('[ONBOARDING_PROGRESS] stamp failed:', e?.message || e);
    return false;
  }
}
