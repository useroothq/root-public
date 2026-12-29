// GET-1276: new calls keep topics current, only where topics are in use.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { queueTopics, runTopicCatchUp } from '../src/signals/topicRefresh.mjs';

test('a workspace that never built topics is not queued', async () => {
  const n = await queueTopics({}, 'ws-new', ['a', 'b'], { topicWorkspaces: async () => ['ws-other'], delayMs: 10_000_000 });
  assert.equal(n, 0);
});

test('a live read with allowBootstrap queues records even before first backfill', async () => {
  const n = await queueTopics({}, 'ws-new', ['a', 'b'], { allowBootstrap: true, topicWorkspaces: async () => [], delayMs: 10_000_000 });
  assert.equal(n, 2);
});

test('a workspace using topics queues each record once', async () => {
  const n = await queueTopics({}, 'ws-1', ['a', 'a', 'b', null], { topicWorkspaces: async () => ['ws-1'], delayMs: 10_000_000 });
  assert.equal(n, 2);
});

test('the sweep skips a workspace out of credits and reads the others', async () => {
  const ran = [];
  const done = await runTopicCatchUp({ supabase: {}, deps: {
    topicWorkspaces: async () => ['broke', 'ok'],
    mayRead: async (ws) => ({ allowed: ws === 'ok' }),
    pendingRecords: async (_db, ws) => [{ entity_id: `${ws}-r1` }, { entity_id: `${ws}-r2` }],
    run: async (_db, ws, id) => { ran.push(id); return { facts: 1 }; },
  } });
  assert.deepEqual(ran, ['ok-r1', 'ok-r2']);
  assert.equal(done, 2);
});

test('root backfill: the topics phase reads every record behind, then the pages, on the asker it is given', async () => {
  const { topicsPhase } = await import('../src/signals/topicRefresh.mjs');
  const seen = [];
  const progress = [];
  const t = await topicsPhase({}, 'ws', { windowDays: 3, onProgress: (p) => progress.push(p.done), deps: {
    pendingRecords: async (_db, _ws, { since }) => { assert.ok(Date.parse(since) > Date.now() - 4 * 86_400_000); return [{ entity_id: 'a' }, { entity_id: 'b' }]; },
    ask: async () => null,
    consolidate: async (_db, _ws, id) => { seen.push(id); return { facts: 2, beliefs_created: 1, beliefs_updated: 0, failed_batches: 0 }; },
    refreshPages: async () => 4,
  } });
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(t.facts, 4);
  assert.equal(t.pages, 4);
  assert.deepEqual(progress.slice(0, 3), [0, 1, 2]);
});

test('the sweep splits mixed points in every workspace it may read (GET-1392), and a failure there stops nothing', async () => {
  const split = [];
  const done = await runTopicCatchUp({ supabase: {}, deps: {
    topicWorkspaces: async () => ['broke', 'a', 'b'],
    mayRead: async (ws) => ({ allowed: ws !== 'broke' }),
    pendingRecords: async () => [],
    splitMixed: async (_db, ws) => { split.push(ws); if (ws === 'a') throw new Error('model down'); return { points: 0 }; },
  } });
  assert.deepEqual(split, ['a', 'b']);
  assert.equal(done, 0);
});

test('splitMixed hands the workspace\'s topics model to the split and applies it', async () => {
  const { splitMixed, MIXED_PER_SWEEP } = await import('../src/signals/topicRefresh.mjs');
  const calls = [];
  const fake = { from: (table) => { calls.push(table); const q = new Proxy({}, { get: (_t, p) => p === 'then' ? (r) => r({ data: [], error: null }) : () => q }); return q; } };
  const r = await splitMixed(fake, 'ws', { ask: async () => null });
  assert.equal(r.points, 0);
  assert.deepEqual(calls, ['memory_beliefs']);
  assert.equal(MIXED_PER_SWEEP, 10);
});
