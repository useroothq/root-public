// Regression tests for worker_runs retention pruning (GET-1999).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pruneWorkerRuns } from '../src/workers/heartbeat.mjs';

test('pruneWorkerRuns deletes worker_runs older than keepDays', async () => {
  let seenTable = null;
  let seenCol = null;
  let seenCutoff = null;
  const fakeDb = {
    from(table) {
      seenTable = table;
      return {
        delete() { return this; },
        lt(col, val) {
          seenCol = col;
          seenCutoff = val;
          return Promise.resolve({ error: null, count: 42 });
        },
      };
    },
  };
  const now = Date.parse('2026-12-29T00:00:00Z');
  const res = await pruneWorkerRuns(fakeDb, { keepDays: 30, now });
  assert.equal(seenTable, 'worker_runs');
  assert.equal(seenCol, 'started_at');
  assert.equal(seenCutoff, '2026-11-29T00:00:00.000Z');
  assert.equal(res.deleted, 42);
});
