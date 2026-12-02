// The route decides what runs (GET-1147): routeCall reads who the call is with once, before
// extraction and scoring run beside each other, and asks nothing while history is only being filed
// or credits are paused. isSellingCall then lets the call score, the after-call draft and the
// follow-up card run only on a call with someone we sell to.
//
// Run: node --test apps/worker/tests/callRoute.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeGroups, isSellingCall, sellsTo } from '@useroothq/core';
import { routeCall } from '../src/signals/relationship.mjs';

const args = { supabase: null, workspaceId: 'ws', participants: [{ name: 'Mira Holt' }], transcript: 'Fund update.', sourceRef: 'source://x/1' };

test('the route asks nothing while history is only being filed, or while credits are paused', async () => {
  let asked = 0;
  const deps = { loadGroups: async () => mergeGroups([]), ask: async () => { asked++; return '{}'; } };
  assert.equal(await routeCall(args, { ...deps, syncOnly: () => true }), null);
  assert.equal(await routeCall(args, { ...deps, syncOnly: () => false, mayRead: async () => ({ allowed: false }) }), null);
  assert.equal(asked, 0);
  assert.equal(await routeCall({ ...args, transcript: '' }, deps), null);
});

test('the route never throws: a failing read comes back as nothing, and the call is read as before', async () => {
  const db = { from: () => { throw new Error('db down'); } };
  const out = await routeCall({ ...args, supabase: db }, {
    syncOnly: () => false, mayRead: async () => ({ allowed: true }),
    loadGroups: async () => { throw new Error('db down'); }, ask: async () => { throw new Error('model down'); },
  });
  assert.equal(out, null);
});

function verdictDb(row) {
  const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: row, error: null }) };
  return { from: (t) => (t === 'extraction_groups' ? { select: () => ({ eq: async () => ({ data: [], error: null }) }) } : q) };
}

test('a call is coached only when someone on it is someone we sell to; no verdict means as before', async () => {
  assert.equal(await isSellingCall(verdictDb({ group_key: 'investor', people: ['investor'] }), 'ws', 'r'), false);
  assert.equal(await isSellingCall(verdictDb({ group_key: 'friend', people: ['friend', 'teammate'] }), 'ws', 'r'), false);
  assert.equal(await isSellingCall(verdictDb({ group_key: 'prospect', people: ['investor', 'prospect'] }), 'ws', 'r'), true);
  assert.equal(await isSellingCall(verdictDb(null), 'ws', 'r'), true);
  assert.equal(await isSellingCall(verdictDb(null), 'ws', null), true);
});

test("a workspace's own group sells only when it keeps buying signals", () => {
  const [own] = mergeGroups([{ key: 'resellers', label: 'Resellers', description: 'Shops that resell us.', categories: ['buying_signal'] }]).slice(-1);
  assert.equal(sellsTo(own), true);
  assert.equal(sellsTo(mergeGroups([]).find(g => g.key === 'other_business')), false);
});

test("a fact between ourselves is said to no buyer, and keeps the account it came up on", async () => {
  const { ourSideMetadata } = await import('../src/signals/ourSide.mjs');
  const team = ourSideMetadata({ category: 'our_decision', contactId: 'team', betweenUs: true, onAccountId: 'acme' });
  assert.equal(team.said_to_contact_id, null);
  assert.equal(team.between_us, true);
  assert.equal(team.on_account_id, 'acme');
  const toThem = ourSideMetadata({ category: 'our_commitment', contactId: 'rowan' });
  assert.equal(toThem.said_to_contact_id, 'rowan');
  assert.equal(toThem.between_us, undefined);
});
