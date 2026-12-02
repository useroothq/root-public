// A backfill's phase 1 (GET-1159): who each person is, once, before anything is extracted, and the
// gate: proceed by default, accept with --yes, wait with --confirm until confirmed, read-now or timeout.
//
// Run: cd apps/worker && node --test tests/relationshipPhase.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { relationshipPhase } from '../src/workers/relationshipPhase.mjs';

const summary = { ids: ['c1', 'c2'], people: 5, judged: 2, to_confirm: 1, top: [{ contact_id: 'c1', name: 'Ivy Calder', group: 'prospect', confidence: 0.4, reason: 'Pricing talk' }] };
function harness(state = {}, { left = [1, 0] } = {}) {
  const patches = [], accepted = [];
  let jobState = { ...state };
  const supabase = { from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: { state: jobState } }) }; return q; } };
  const deps = {
    propose: async () => summary,
    accept: async (_db, ws, ids, owner) => accepted.push([ws, ids, owner]),
    stillToConfirm: async () => (left.length > 1 ? left.shift() : left[0]),
  };
  const patch = async (p) => { patches.push(p); jobState = { ...jobState, ...p }; };
  const job = { job_id: 'j1', workspace_id: 'ws', window_days: 90, state: { own_model: { owner_user_id: 'u-ren' }, ...state } };
  return { supabase, deps, patch, patches, accepted, job, setState: (s) => { jobState = { ...jobState, ...s }; } };
}

test('by default, phase 1 proposes and extraction goes ahead; a resumed job does not judge again', async () => {
  const h = harness();
  assert.equal(await relationshipPhase(h.supabase, h.job, { patch: h.patch, deps: h.deps }), 'go');
  assert.equal(h.patches[0].reading.kind, 'relationships');
  const rel = h.patches.at(-1).relationships;
  assert.deepEqual([rel.done, rel.mode, rel.judged, rel.judged_ids], [true, 'proceed', 2, ['c1', 'c2']]);
  let again = 0;
  await relationshipPhase(h.supabase, { ...h.job, state: { ...h.job.state, relationships: rel } }, { patch: h.patch, deps: { ...h.deps, propose: async () => { again++; return summary; } } });
  assert.equal(again, 0);
});

test('--yes accepts every proposal this phase made, as the owner', async () => {
  const h = harness({ confirm: 'yes' });
  await relationshipPhase(h.supabase, h.job, { patch: h.patch, deps: h.deps });
  assert.deepEqual(h.accepted, [['ws', ['c1', 'c2'], 'u-ren']]);
});

test('--confirm waits until the people worth asking are confirmed', async () => {
  const h = harness({ confirm: 'wait' }, { left: [2, 1, 0] });
  let slept = 0;
  const out = await relationshipPhase(h.supabase, h.job, { patch: h.patch, deps: h.deps, sleep: async () => { slept++; } });
  assert.equal(out, 'go');
  assert.equal(slept, 2);
  assert.equal(h.patches.at(-1).relationships.released_by, 'confirmed');
});

test('--confirm lets go on "read now", or after the timeout; a queue that cannot wait gets "waiting"', async () => {
  const h = harness({ confirm: 'wait' }, { left: [3] });
  let n = 0;
  await relationshipPhase(h.supabase, h.job, { patch: h.patch, deps: h.deps, sleep: async () => { if (++n === 2) h.setState({ read_now: true }); } });
  assert.equal(h.patches.at(-1).relationships.released_by, 'read_now');

  const t = harness({ confirm: 'wait' }, { left: [3] });
  let clock = 0;
  await relationshipPhase(t.supabase, t.job, { patch: t.patch, deps: t.deps, now: () => clock, sleep: async () => { clock += 60_000; }, timeoutMs: 180_000 });
  assert.equal(t.patches.at(-1).relationships.released_by, 'timeout');

  const q = harness({ confirm: 'wait' }, { left: [3] });
  assert.equal(await relationshipPhase(q.supabase, q.job, { patch: q.patch, deps: q.deps, block: false }), 'waiting');
});
