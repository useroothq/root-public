// GET-1865: one resumable onboarding state (the GTM Brain, the audit, the roadmap) for every agent and the app.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onboardingProgress, withDeferral, readProgress, stampOnboardingDone, DEFERRABLE_STEPS } from '../src/lib/onboardingProgress.mjs';

const states = (o) => Object.fromEntries(o.steps.map((s) => [s.id, s.state]));
const AT = '2026-12-09T10:00:00.000Z';

test('a fresh workspace: nothing started, the Brain is next', () => {
  const o = onboardingProgress({ brain: { setup: 'none' }, audit_readings: 0, audit_roadmaps: 0 }, {});
  assert.deepEqual(states(o), { foundation: 'not_started', audit: 'not_started', roadmap: 'not_started' });
  assert.equal(o.next, 'foundation');
  assert.equal(o.done, false);
  assert.equal(o.done_at, null);
});

test('the Brain\'s setup run gives its state: in progress, waiting for the user, done', () => {
  const at = (setup) => states(onboardingProgress({ brain: { setup }, audit_readings: 0, audit_roadmaps: 0 }, {})).foundation;
  assert.equal(at('queued'), 'in_progress');
  assert.equal(at('running'), 'in_progress');
  assert.equal(at('waiting'), 'waiting_for_input');
  assert.equal(at('done'), 'complete');
  // Older workspaces: an ICP means the Brain is there.
  assert.equal(states(onboardingProgress({ has_icp: true, brain: { setup: 'none' } }, {})).foundation, 'complete');
  // Not read: unknown, never "done".
  assert.equal(states(onboardingProgress({}, {})).foundation, 'unknown');
});

test('Brain, audit and roadmap done: onboarding is done, nothing is next', () => {
  const o = onboardingProgress({ brain: { setup: 'done' }, audit_readings: 2, audit_roadmaps: 1 }, {});
  assert.deepEqual(states(o), { foundation: 'complete', audit: 'complete', roadmap: 'complete' });
  assert.equal(o.next, null);
  assert.equal(o.done, true);
});

test('the audit skipped with no other data: the roadmap waits with it, and onboarding is done', () => {
  const o = onboardingProgress({ brain: { setup: 'done' }, audit_readings: 0, audit_roadmaps: 0 }, { deferred: { audit: { at: AT, by: 'u1' } } });
  assert.deepEqual(states(o), { foundation: 'complete', audit: 'deferred', roadmap: 'deferred' });
  assert.equal(o.steps[1].deferred_at, AT);
  assert.equal(o.steps[2].because, 'audit_deferred');
  assert.equal(o.done, true);
  assert.equal(o.next, null);
});

test('the audit skipped but email is connected: the roadmap can still be built, so it is still to do', () => {
  const o = onboardingProgress({ brain: { setup: 'done' }, audit_readings: 0, audit_roadmaps: 0, email_connected: true }, { deferred: { audit: { at: AT } } });
  assert.equal(states(o).roadmap, 'not_started');
  assert.equal(o.next, 'roadmap');
  assert.equal(o.done, false);
});

test('the Brain is never skipped: a skipped audit does not finish onboarding before the Brain', () => {
  const o = onboardingProgress({ brain: { setup: 'none' }, audit_readings: 0, audit_roadmaps: 0 }, { deferred: { audit: { at: AT } } });
  assert.equal(o.done, false);
  assert.equal(o.next, 'foundation');
  assert.throws(() => withDeferral({}, { defer: 'foundation' }), (e) => e.code === 'not_deferrable');
  assert.deepEqual(DEFERRABLE_STEPS, ['audit', 'roadmap']);
});

test('a done workspace stays done: it never un-finishes (legacy workspaces, later regressions)', () => {
  const legacy = onboardingProgress({ brain: { setup: 'none' }, audit_readings: 0, audit_roadmaps: 0 }, { done_at: AT, legacy: true });
  assert.equal(legacy.done, true);
  assert.equal(legacy.legacy, true);
  assert.equal(legacy.done_at, AT);
  // The per-step states are still the truth, so the agent can still offer the Brain.
  assert.equal(states(legacy).foundation, 'not_started');
});

test('counts that cannot be read (an older build) do not hold onboarding up', () => {
  const o = onboardingProgress({ brain: { setup: 'done' }, audit_readings: null, audit_roadmaps: null }, {});
  assert.deepEqual(states(o), { foundation: 'complete', audit: 'unknown', roadmap: 'unknown' });
  assert.equal(o.done, true);
});

test('skip and resume: retries keep the first time; resume takes it back up', () => {
  const once = withDeferral({}, { defer: 'audit', by: 'u1', now: AT });
  assert.deepEqual(once.deferred.audit, { at: AT, by: 'u1' });
  const again = withDeferral(once, { defer: 'audit', by: 'u2', now: '2026-12-10T00:00:00.000Z' });
  assert.deepEqual(again.deferred.audit, { at: AT, by: 'u1' }, 'a retry is not a new decision');
  const back = withDeferral({ ...again, done_at: AT }, { resume: 'audit' });
  assert.deepEqual(back.deferred, {});
  assert.equal(back.done_at, AT, 'everything else stored is kept');
});

test('malformed stored progress reads as nothing stored', () => {
  for (const raw of [null, undefined, [], 'x', 3, { deferred: 'x' }, { deferred: { audit: { at: 5 } } }, { done_at: 5 }]) {
    assert.deepEqual(readProgress(raw), { deferred: {}, done_at: null, legacy: false });
  }
});

test('stampOnboardingDone writes once, only where done_at is not set', async () => {
  const calls = [];
  const db = {
    from: (t) => ({
      update: (v) => ({
        eq: (c, id) => ({
          is: (k, n) => ({
            select: async () => { calls.push({ t, v, c, id, k, n }); return { data: [{ id }], error: null }; },
          }),
        }),
      }),
    }),
  };
  assert.equal(await stampOnboardingDone(db, 'ws1', { deferred: { audit: { at: AT } } }, AT), true);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].v, { onboarding_progress: { deferred: { audit: { at: AT } }, done_at: AT } });
  assert.deepEqual([calls[0].k, calls[0].n], ['onboarding_progress->>done_at', null]);
  // Already stamped: no write.
  assert.equal(await stampOnboardingDone(db, 'ws1', { done_at: AT }, AT), false);
  assert.equal(calls.length, 1);
  // A failing write never throws.
  const broken = { from: () => { throw new Error('down'); } };
  assert.equal(await stampOnboardingDone(broken, 'ws1', {}, AT), false);
});
