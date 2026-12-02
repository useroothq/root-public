// Own-plan mode (GET-1289): a workspace that reads on its people's own plans never reads on ours,
// unless every runner has been away past the fallback it opted into.
//
// Run: node --test apps/worker/tests/ownPlanGate.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { withOwnModel } from '@useroothq/core';
import { ownPlanHolds, _resetOwnPlanCache } from '../src/lib/creditGate.mjs';

const WS = '00000000-0000-4000-8000-0000000000aa';
const NOW = Date.parse('2026-11-13T12:00:00Z');

/** Just enough of supabase for loadReading. */
function db({ reading, lastSeen = null, fail = false }) {
  let lookups = 0;
  const q = (table) => {
    const chain = {
      select: () => chain, eq: () => chain, order: () => chain,
      limit: async () => ({ data: lastSeen ? [{ last_seen_at: lastSeen }] : [], error: null }),
      maybeSingle: async () => { lookups++; return fail ? { data: null, error: new Error('down') } : { data: { reading }, error: null }; },
    };
    return chain;
  };
  return { from: q, get lookups() { return lookups; } };
}

beforeEach(() => _resetOwnPlanCache());

test('a hosted workspace is not held', async () => {
  assert.equal(await ownPlanHolds(WS, { supabase: db({ reading: { mode: 'hosted' } }), now: () => NOW }), null);
});

test('an own-plan workspace is held shut, with its reason', async () => {
  const r = await ownPlanHolds(WS, { supabase: db({ reading: { mode: 'own_plan' } }), now: () => NOW });
  assert.deepEqual(r, { allowed: false, reason: 'own_plan', hardCap: false, untilStop: null });
});

test('the fallback opens it once every runner has been away that long', async () => {
  const away = new Date(NOW - 10 * 3_600_000).toISOString();
  assert.equal(await ownPlanHolds(WS, { supabase: db({ reading: { mode: 'own_plan', fallback_after_hours: 6 }, lastSeen: away }), now: () => NOW }), null);
});

test('a failed lookup keeps the last answer: own plan stays shut through an outage', async () => {
  let t = NOW;
  await ownPlanHolds(WS, { supabase: db({ reading: { mode: 'own_plan' } }), now: () => t });
  t += 5 * 60_000;
  const r = await ownPlanHolds(WS, { supabase: db({ fail: true }), now: () => t });
  assert.equal(r?.reason, 'own_plan');
});

test('the answer is cached for a minute', async () => {
  const d = db({ reading: { mode: 'own_plan' } });
  await ownPlanHolds(WS, { supabase: d, now: () => NOW });
  await ownPlanHolds(WS, { supabase: d, now: () => NOW + 30_000 });
  assert.equal(d.lookups, 1);
});

test('inside a person\'s own-plan read the gate is open', async () => {
  const { mayReadWorkspace } = await import('../src/lib/creditGate.mjs');
  await withOwnModel(async () => ({ text: '' }), async () => {
    assert.equal((await mayReadWorkspace(WS)).allowed, true);
  });
});
