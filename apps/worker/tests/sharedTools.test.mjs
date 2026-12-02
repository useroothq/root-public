// What a tool connected for the whole team files is the company's (GET-1087): it shares itself,
// except a teammate, a Slack DM, or a record somebody already decided about.
//
// Run: node --test apps/worker/tests/sharedTools.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSharedToolActivity, shareFromSharedTool } from '@useroothq/core';

test('the team tools share, the personal ones and Slack DMs do not', () => {
  assert.equal(isSharedToolActivity('instantly', 'email_sent'), true);
  assert.equal(isSharedToolActivity('slack', 'slack_message'), true);
  assert.equal(isSharedToolActivity('slack', 'slack_dm'), false);
  assert.equal(isSharedToolActivity('gmail', 'email_received'), false);
  assert.equal(isSharedToolActivity('wispr', 'meeting_held'), false);
});

function fakeDb(tables) {
  const writes = [];
  const from = (name) => {
    let rows = [...(tables[name] ?? [])];
    const q = {
      select() { return q; },
      eq(k, v) { rows = rows.filter(r => r[k] === v); return q; },
      in(k, vs) { rows = rows.filter(r => vs.includes(r[k])); return q; },
      is(k, v) { rows = rows.filter(r => (r[k] ?? null) === v); return q; },
      not() { return q; }, order() { return q; }, limit() { return q; },
      insert(row) { writes.push({ name, row }); (tables[name] ??= []).push(...[].concat(row)); return { select() { return { single: async () => ({ data: [].concat(row)[0], error: null }) }; }, then: (r) => Promise.resolve({ error: null }).then(r) }; },
      update(patch) { writes.push({ name, patch }); return q; },
      upsert(row) { writes.push({ name, row }); return q; }, delete() { return q; }, gte() { return q; }, lt() { return q; }, or() { return q; }, range() { return q; },
      then(res) { return Promise.resolve({ data: rows, error: null }).then(res); },
      maybeSingle: async () => ({ data: rows[0] ?? null, error: null }),
      single: async () => ({ data: rows[0] ?? null, error: null }),
    };
    return q;
  };
  return { from, writes, tables, rpc: async () => ({ data: null, error: null }) };
}

test('shares a new person, never a teammate, and never one a person took back', async () => {
  const db = fakeDb({
    claims: [
      { workspace_id: 'w', entity_id: 'mate', property: 'is_internal', value: true, invalid_at: null },
      { workspace_id: 'w', entity_id: 'undone', property: 'is_shared', value: true, invalid_at: '2026-11-01' },
    ],
    entity_identifiers: [], workspace_members: [], workflow_provider_connections: [], workspace_linkedin_connections: [],
  });
  const n = await shareFromSharedTool(db, 'w', ['new', 'mate', 'undone', null]);
  assert.equal(n, 1);
  const shared = db.writes.filter(w => JSON.stringify(w).includes('is_shared')).map(w => JSON.stringify(w));
  assert.ok(shared.every(w => !w.includes('mate') && !w.includes('undone')));
});
