// The audit trail's own guarantees.
//
// A row in agent_actions renders an Undo button, and that button is a PROMISE. These tests
// are about the promise holding in the cases where it would be easy for it not to: a tool
// that refused, a snapshot that failed, a second click, a restore that throws.
//
// Run: node --test apps/api/tests/agentActions.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReversible, withAgentAction, undoAgentAction } from '../src/lib/agentActions.mjs';

/** A Supabase stand-in that records what was written and can be told to fail. */
function fakeSupabase(seed = {}) {
  const rows = { agent_actions: [], ...seed };
  const api = {
    inserted: [],
    updated: [],
    from(table) {
      const q = {
        _table: table, _filters: {},
        select() { return q; },
        eq(k, v) { q._filters[k] = v; return q; },
        maybeSingle: async () => ({ data: (rows[table] ?? []).find(r =>
          Object.entries(q._filters).every(([k, v]) => r[k] === v)) ?? null }),
        insert: async (row) => { api.inserted.push({ table, row }); (rows[table] ??= []).push(row); return { error: null }; },
        update(patch) { api.updated.push({ table, patch, filters: q._filters }); return q; },
        delete() { api.deleted = true; return q; },
        then: (res) => res({ error: null }),
      };
      return q;
    },
  };
  return api;
}

test('only the genuinely reversible tools are recorded', () => {
  // The registry is short ON PURPOSE. `record` folds an observation into derived claims and
  // `train_icp_model` rescores the whole workspace — "undo" on either means "put back
  // something that looks like the old value", and the first time a user learns that is what
  // it meant, every honest thing in the product is worth less.
  assert.equal(isReversible('set_workspace_stages'), true);
  assert.equal(isReversible('write_icp'), true);
  assert.equal(isReversible('record'), false);
  assert.equal(isReversible('train_icp_model'), false);
  assert.equal(isReversible('get_account'), false);
});

test('a non-reversible tool passes straight through and writes nothing', async () => {
  const supabase = fakeSupabase();
  const out = await withAgentAction('get_account', async () => ({ ok: true }), { supabase, workspaceId: 'w1' });
  assert.deepEqual(out, { ok: true });
  assert.equal(supabase.inserted.length, 0);
});

test('a tool that REFUSED changes nothing, so nothing is logged', async () => {
  // Otherwise the list fills with non-events and people learn to ignore it — which is the
  // same as not having it.
  const supabase = fakeSupabase();
  const out = await withAgentAction(
    'set_workspace_stages',
    async () => ({ error: 'not_permitted' }),
    { supabase, workspaceId: 'w1' },
  );
  assert.deepEqual(out, { error: 'not_permitted' });
  assert.equal(supabase.inserted.length, 0);
});

test('the wrapper returns the tool output untouched', async () => {
  // If recording changed what the agent gets back, the agent would start working around the
  // audit trail.
  const supabase = fakeSupabase();
  const payload = { saved: 3, stages: [{ label: 'Lead' }] };
  const out = await withAgentAction('set_workspace_stages', async () => payload, { supabase, workspaceId: 'w1' });
  assert.equal(out, payload);
});

test('a logging failure never breaks the tool', async () => {
  // An audit trail that can take the product down is a worse trade than a gap in the record.
  const broken = { from() { throw new Error('db is down'); }, inserted: [] };
  const out = await withAgentAction('set_workspace_stages', async () => ({ saved: 1 }), {
    supabase: broken, workspaceId: 'w1',
  });
  assert.deepEqual(out, { saved: 1 });
});

test('an unknown before-state refuses the undo instead of guessing', async () => {
  // "There was nothing" and "we could not read it" are different facts, and only one of them
  // is safe to restore. Restoring null over a real stage set would delete the ladder.
  const supabase = fakeSupabase({
    agent_actions: [{ id: 'a1', workspace_id: 'w1', tool: 'set_workspace_stages', before_state: { unknown: true }, after_state: {}, undone_at: null }],
  });
  const r = await undoAgentAction(supabase, 'w1', 'a1', 'u1');
  assert.equal(r.error, 'before_state_unknown');
  assert.ok(r.message.length, 'must say why, not just fail');
});

test('an already-undone action cannot be undone twice', async () => {
  const supabase = fakeSupabase({
    agent_actions: [{ id: 'a1', workspace_id: 'w1', tool: 'set_workspace_stages', before_state: { value: [] }, after_state: {}, undone_at: '2026-09-11T00:00:00Z' }],
  });
  assert.equal((await undoAgentAction(supabase, 'w1', 'a1', 'u1')).error, 'already_undone');
});

test('an action in another workspace is not found', async () => {
  // The row is addressed by a bare id, so the workspace filter is the tenant guard.
  const supabase = fakeSupabase({
    agent_actions: [{ id: 'a1', workspace_id: 'w1', tool: 'write_icp', before_state: { value: 'x' }, after_state: {}, undone_at: null }],
  });
  assert.equal((await undoAgentAction(supabase, 'w2', 'a1', 'u1')).error, 'not_found');
});

test('undoing a FIRST ICP write is refused rather than deleting the ICP', async () => {
  // Nothing to put back is a real state. The ICP gates onboarding and feeds scoring, so
  // "undo" here would break more than it fixed, and quietly.
  const supabase = fakeSupabase({
    agent_actions: [{ id: 'a1', workspace_id: 'w1', tool: 'write_icp', before_state: { value: null }, after_state: { value: 'new icp' }, undone_at: null }],
  });
  const r = await undoAgentAction(supabase, 'w1', 'a1', 'u1');
  assert.equal(r.error, 'restore_failed');
  assert.match(r.message, /no ICP before/i);
});

test('a failed restore leaves the row NOT marked undone', async () => {
  // The other order — mark, then restore — leaves a row claiming a reversal that never
  // happened, which is the one failure this table exists to make impossible.
  const supabase = fakeSupabase({
    agent_actions: [{ id: 'a1', workspace_id: 'w1', tool: 'write_icp', before_state: { value: null }, after_state: {}, undone_at: null }],
  });
  await undoAgentAction(supabase, 'w1', 'a1', 'u1');
  assert.equal(supabase.updated.length, 0, 'nothing should have been marked undone');
});
