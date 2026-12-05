// Our team's position on an account, filed from an internal meeting's summary (GET-1805).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileTeamPositions } from '../src/signals/teamPositions.mjs';

function fakeDb(tables = {}) {
  const inserts = [];
  return {
    inserts,
    from(table) {
      const q = {
        select() { return q; }, eq() { return q; }, like() { return q; }, ilike() { return q; }, is() { return q; }, limit() { return q; },
        update() { return q; }, order() { return q; }, maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        insert(row) { inserts.push(row); q.row = row; return q; },
        single() { return Promise.resolve({ data: { id: `c${inserts.length}`, ...q.row }, error: null }); },
        then(res, rej) { return Promise.resolve({ data: tables[table] ?? [], error: null }).then(res, rej); },
      };
      return q;
    },
  };
}

const summary = {
  summary: ['x'], accounts: [], insights: [], open_issues: [], mentions: [],
  decisions: [{ scope: 'account:Harborline', topic: 'Pilot price', decision: 'Offer the pilot free for a month', owner: 'Theo', status: 'decided', quote: 'free for a month' }],
  next_steps: [
    { scope: 'account:Fernpoint, Inc.', owner: 'Speaker 2', action: 'Send the security answers', due: null },
    { scope: 'account:Nowhere Ltd', owner: null, action: 'Look them up', due: null },
    { scope: 'company', owner: null, action: 'Update the pricing page', due: null },
  ],
};
const roster = [{ userId: 'u-theo', name: 'Theo Bramwell', email: null }, { userId: 'u-avery', name: 'Avery Castellan', email: null }];

test('positions land on the accounts the call named, as our team, with the member and the call; unknown accounts are skipped', async () => {
  const sb = fakeDb({ companies: [{ id: 'co-fern', name: 'Fernpoint' }] });
  const r = await fileTeamPositions({ supabase: sb, workspaceId: 'ws', summary, sourceRef: 'source://granola/m1', documentId: 'doc1',
    occurredAt: '2026-12-04T10:00:00Z', resolvedCompanies: [{ name: 'Harborline', entityId: 'co-harb' }], sourceSystem: 'granola', title: 'Founders sync', roster });
  assert.equal(r.written, 2);
  assert.deepEqual(r.skipped, ['Nowhere Ltd']);
  const [dec, plan] = sb.inserts.map(i => i.value ?? i);
  const rows = sb.inserts;
  assert.equal(rows[0].entity_id, 'co-harb');
  assert.equal(dec.category, 'our_decision');
  assert.equal(dec.metadata.side, 'ours');
  assert.equal(dec.metadata.team_position, true);
  assert.equal(dec.metadata.between_us, true);
  assert.equal(dec.metadata.on_account_id, 'co-harb');
  assert.equal(dec.metadata.said_to_contact_id, null);
  assert.equal(dec.metadata.speaker, 'Theo');
  assert.equal(dec.metadata.speaker_user_id, 'u-theo');
  assert.equal(dec.metadata.document_id, 'doc1');
  assert.equal(dec.metadata.source_ref, 'source://granola/m1');
  assert.equal(dec.metadata.source_title, 'Founders sync');
  assert.equal(rows[1].entity_id, 'co-fern', '"Fernpoint, Inc." is the Fernpoint on file');
  assert.equal(plan.category, 'our_plan');
  assert.equal(plan.metadata.speaker_user_id, undefined, '"Speaker 2" is no member');
});

test('no account-scoped items, nothing filed', async () => {
  const sb = fakeDb();
  const r = await fileTeamPositions({ supabase: sb, workspaceId: 'ws', summary: { ...summary, decisions: [], next_steps: [] }, sourceRef: 'source://x/1', roster });
  assert.equal(r.written, 0);
  assert.equal(sb.inserts.length, 0);
});
