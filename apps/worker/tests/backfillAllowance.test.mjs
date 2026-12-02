// A backfill is never free (GET-1446): on our models it is paid from usage, like any read, so the
// one question is the usage gate. There is no separate backfill allowance or window any more.
// (It used to run to its own allowance in credits, GET-699.)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillCreditState, BACKFILL_CREDIT_FLOOR } from '../src/utils/credits.mjs';
import { readWorkspace } from '../src/workers/emailThreadsDaily.mjs';

const job = (over = {}) => ({
  job_id: 'j1', workspace_id: 'ws1', window_days: 90,
  state: { started_at: '2026-10-02T12:00:00Z', estimate: { allowance: 6000 } },
  ...over,
});

test('usage left: the backfill runs, whatever its old allowance said', async () => {
  const asks = [];
  const s = await backfillCreditState({}, job(), { selfHosted: false, mayReadWorkspace: async (ws, o) => { asks.push([ws, o]); return { allowed: true, reason: null, untilStop: null }; } });
  assert.equal(s.gated, false);
  assert.equal(s.kind, 'usage');
  assert.deepEqual(asks, [['ws1', { fresh: true }]]);
});

test('usage paused: the backfill pauses (below the floor)', async () => {
  const s = await backfillCreditState({}, job(), { selfHosted: false, mayReadWorkspace: async () => ({ allowed: false, reason: 'usage_paused' }) });
  assert.equal(s.gated, true);
  assert.equal(s.remaining, 0);
  assert.ok(s.remaining <= BACKFILL_CREDIT_FLOOR);
  assert.equal(s.reason, 'usage_paused');
});

test('a gate error does not wedge the backfill', async () => {
  const s = await backfillCreditState({}, job(), { selfHosted: false, mayReadWorkspace: async () => { throw new Error('down'); } });
  assert.equal(s.gated, false);
});

test('self-host: never gated', async () => {
  const s = await backfillCreditState({}, job(), { selfHosted: true, mayReadWorkspace: async () => ({ allowed: false }) });
  assert.equal(s.gated, false);
  assert.equal(s.kind, 'self_hosted');
});

// The backfill's email read is the usage gate's like every read.
function harness(n, gateAnswer) {
  const due = Array.from({ length: n }, (_, i) => ({ key: `t${i}` }));
  return {
    deps: {
      threadsToRead: async () => ({ due, externalIds: new Set(), reread: 0, skippedThreads: [] }),
      hydrateThreadBodies: async () => {},
      selectEmailThreads: ({ threads }) => ({ units: [...threads.values()], skippedThreads: [] }),
      markThreadSkipped: async () => {},
      readGmailThread: async () => ({ facts: [], commitments: [] }),
      mayReadWorkspace: async () => gateAnswer,
      noteCreditsSpent: () => {},
    },
  };
}

test('a backfill email read stops when usage is paused', async () => {
  const h = harness(10, { allowed: false, reason: 'usage_paused', hardCap: false, untilStop: null });
  const stats = await readWorkspace({}, 'ws1', { countsAgainstMonth: true, deps: h.deps });
  assert.equal(stats.read, 0);
});

test('a backfill email read runs while there is usage', async () => {
  const h = harness(12, { allowed: true, reason: null, hardCap: false, untilStop: null });
  const stats = await readWorkspace({}, 'ws1', { countsAgainstMonth: true, maxThreads: 5000, deps: h.deps });
  assert.equal(stats.read, 12);
});
