// The scorecard follows the ICP file unless it has learned something (GET-1531).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rebuildScoringIfUnlearned, scorecardHasLearned } from '../src/lib/icpContextFile.mjs';

const counting = (runs, manual) => ({
  from: (t) => {
    const q = { select: () => q, eq: () => q, then: (ok) => Promise.resolve({ count: t === 'scorecard_runs' ? runs : manual, error: null }).then(ok) };
    return q;
  },
});

test('a scorecard seeded from prose and never touched is rebuilt from the new ICP', async () => {
  const builds = [];
  const out = await rebuildScoringIfUnlearned(counting(0, 0), 'ws', { build: async (_sb, _ws, o) => { builds.push(o); return { status: 'created', signals: 9 }; } });
  assert.deepEqual(builds, [{ rebuild: true }], 'forced: an existing scorecard is replaced');
  assert.equal(out.status, 'rebuilt');
  assert.equal(out.signals, 9);
});

test('one that learned from outcomes, or has a rule set by hand, is kept', async () => {
  let built = false;
  const build = async () => { built = true; return { status: 'created' }; };
  assert.equal((await rebuildScoringIfUnlearned(counting(3, 0), 'ws', { build })).status, 'kept_learned');
  assert.equal((await rebuildScoringIfUnlearned(counting(0, 1), 'ws', { build })).status, 'kept_learned');
  assert.equal(built, false, 'nothing it learned is thrown away');
});

test('what the learned check counts, and a database without the tables has nothing to lose', async () => {
  assert.deepEqual(await scorecardHasLearned(counting(2, 1), 'ws'), { learned: true, runs: 2, manual: 1 });
  assert.deepEqual(await scorecardHasLearned(counting(0, 0), 'ws'), { learned: false, runs: 0, manual: 0 });
  assert.deepEqual(await scorecardHasLearned({ from() { throw new Error('no table'); } }, 'ws'), { learned: false, runs: 0, manual: 0 });
});

test('a build that could not run says so rather than claiming a rebuild', async () => {
  const out = await rebuildScoringIfUnlearned(counting(0, 0), 'ws', { build: async () => ({ status: 'not_available' }) });
  assert.equal(out.status, 'not_available');
});
