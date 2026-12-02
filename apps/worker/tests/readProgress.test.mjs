// The own-plan backfill's progress (GET-1208): it moves only on work done, never goes back, and a
// run that stops and starts again carries on from what the last one did.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { phasePlan, startRunProgress, phaseProgress, finishPhase, readProgressTracker } from '../src/lib/readProgress.mjs';

const PLAN = { meeting: 80, call: 20, slack: 0, email_thread: 900 };

test('the estimate sizes the phases nobody has listed yet', () => {
  assert.deepEqual(phasePlan(PLAN), { meetings: 100, slack: 0, email: 900 });
  const rp = startRunProgress(null, PLAN);
  assert.deepEqual(rp.phases.email, { done: 0, total: 900 });
  assert.equal(rp.percent, 0);
});

test('a phase that lists less than its estimate moves the percent up, never down', () => {
  let rp = startRunProgress(null, PLAN);
  rp = phaseProgress(rp, 'meetings', { done: 50, total: 100 }, 't1');
  assert.equal(rp.percent, 5);                                   // 50 of 1000
  rp = finishPhase(phaseProgress(rp, 'meetings', { done: 100, total: 100 }, 't2'), 'slack');
  assert.equal(rp.percent, 10);
  rp = phaseProgress(rp, 'email', { done: 0, total: 400 }, 't3');   // filtered: 400, not 900
  assert.equal(rp.percent, 20);                                  // 100 of 500
  const before = rp.percent;
  rp = phaseProgress(rp, 'email', { done: 0, total: 2000 }, 't4');  // more than estimated
  assert.equal(rp.percent, before, 'a bigger total lowers the share, not the number shown');
});

test('never 100 before the job says done', () => {
  let rp = startRunProgress(null, { meeting: 1, email_thread: 1 });
  rp = finishPhase(phaseProgress(rp, 'meetings', { done: 1, total: 1 }), 'meetings');
  rp = finishPhase(rp, 'slack');
  rp = phaseProgress(rp, 'email', { done: 1, total: 1 });
  assert.equal(rp.percent, 99);
});

test('a second run lists what is left; the phase keeps what the first run read', () => {
  const t = readProgressTracker(null, PLAN, { now: () => 'a' });
  t.patch('meetings', { done: 100, total: 100 });
  t.finish('meetings'); t.finish('slack');
  const first = t.patch('email', { done: 300, total: 600 }).read_progress;
  assert.equal(first.run_started_at, 'a');
  const again = readProgressTracker(first, PLAN, { now: () => 'b' });
  assert.equal(again.current.run_started_at, null, "the last run's clock is not this run's");
  assert.equal(again.current.run_done_start, 400);
  again.patch('meetings', { done: 0, total: 0 });
  const p = again.patch('email', { done: 10, total: 300 }).read_progress;
  assert.deepEqual(p.phases.email, { done: 310, total: 600 });
  assert.equal(p.run_started_at, 'b');
  assert.ok(p.percent >= first.percent);
});

test('without an estimate there is no percent until every phase has listed', () => {
  let rp = startRunProgress(null, null);
  rp = phaseProgress(rp, 'meetings', { done: 5, total: 10 });
  assert.equal(rp.percent, 0);
  rp = finishPhase(finishPhase(phaseProgress(rp, 'meetings', { done: 10, total: 10 }), 'meetings'), 'slack');
  rp = phaseProgress(rp, 'email', { done: 5, total: 40 });
  assert.equal(rp.percent, 30);                                  // 15 of 50
});
