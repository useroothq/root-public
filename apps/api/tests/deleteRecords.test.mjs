// Who may delete an account or a person (GET-1233). DELETE /api/companies/:id deleted for anyone
// signed in who knew the id. Now: a member of the workspace who owns the record, or an owner/admin.
// The gate both delete routes (one and a selection) go through, against the real supabase-js.
//
// Run: cd apps/api && node --test tests/deleteRecords.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakePostgrest } from './fakePostgrest.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';
const ACC_MINE = 'a0000000-0000-4000-8000-000000000001';      // owned by member-1
const ACC_THEIRS = 'a0000000-0000-4000-8000-000000000002';    // owned by member-2
const ACC_NOBODY = 'a0000000-0000-4000-8000-000000000003';    // the company's, no owner
const ACC_PRIVATE = 'a0000000-0000-4000-8000-000000000004';   // member-2's personal account
const ACC_ELSEWHERE = 'a0000000-0000-4000-8000-000000000005'; // another workspace's
const PERSON_MINE = 'b0000000-0000-4000-8000-000000000001';
const PERSON_THEIRS = 'b0000000-0000-4000-8000-000000000002';

const owner = (entity_id, user) => ({ workspace_id: WS, entity_id, property: 'relationship_owner', value: { primary: user }, invalid_at: null });
let tables;
const fresh = () => ({
  workspace_members: [
    { workspace_id: WS, user_id: 'admin-1', role: 'admin' },
    { workspace_id: WS, user_id: 'member-1', role: 'member' },
    { workspace_id: WS, user_id: 'member-2', role: 'member' },
    { workspace_id: OTHER_WS, user_id: 'outsider', role: 'owner' },
  ],
  entities: [
    ...[ACC_MINE, ACC_THEIRS, ACC_NOBODY, ACC_PRIVATE].map(id => ({ id, workspace_id: WS, type: 'company' })),
    { id: ACC_ELSEWHERE, workspace_id: OTHER_WS, type: 'company' },
    { id: PERSON_MINE, workspace_id: WS, type: 'person' },
    { id: PERSON_THEIRS, workspace_id: WS, type: 'person' },
  ],
  claims: [owner(ACC_MINE, 'member-1'), owner(ACC_THEIRS, 'member-2'), owner(ACC_PRIVATE, 'member-2'), owner(PERSON_MINE, 'member-1'), owner(PERSON_THEIRS, 'member-2')],
  relationships: [],
});

let pgrest, deleteGate;
before(async () => {
  tables = fresh();
  pgrest = await startFakePostgrest(() => tables);
  ({ deleteGate } = await import('../src/lib/deleteRecords.mjs'));
});
after(async () => { await pgrest?.close(); });

const { getSupabaseClient } = await import('@useroothq/core');
// member-2's personal account is hidden from everyone else (GET-1143).
const hiddenOf = async (_s, _ws, req) => new Set(req.user === 'member-2' ? [] : [ACC_PRIVATE]);
const gate = (user, ids, kind = 'account', ws = WS) =>
  deleteGate(getSupabaseClient(), { user }, ws, ids, { kind, userId: user, hiddenOf });
const errors = (r) => Object.fromEntries(r.results.map(x => [x.id, x.error ?? 'ok']));

test('a non-member is refused outright', async () => {
  tables = fresh();
  assert.deepEqual(await gate('outsider', [ACC_MINE]), { member: false });
  assert.deepEqual(await gate('nobody-at-all', [ACC_MINE]), { member: false });
});

test('a member deletes only their own account; a teammate\'s is not theirs', async () => {
  tables = fresh();
  const r = await gate('member-1', [ACC_MINE, ACC_THEIRS, ACC_NOBODY, ACC_PRIVATE, ACC_ELSEWHERE, 'nope']);
  assert.deepEqual(errors(r), {
    [ACC_MINE]: 'ok', [ACC_THEIRS]: 'not_yours', [ACC_NOBODY]: 'not_yours',
    [ACC_PRIVATE]: 'not_found', [ACC_ELSEWHERE]: 'not_found', nope: 'invalid_id',
  });
});

test('an admin deletes any account they can see, never another workspace\'s', async () => {
  tables = fresh();
  const r = await gate('admin-1', [ACC_MINE, ACC_THEIRS, ACC_NOBODY, ACC_PRIVATE, ACC_ELSEWHERE]);
  assert.deepEqual(errors(r), {
    [ACC_MINE]: 'ok', [ACC_THEIRS]: 'ok', [ACC_NOBODY]: 'ok', [ACC_PRIVATE]: 'not_found', [ACC_ELSEWHERE]: 'not_found',
  });
});

test('people follow the same rule, and an account id is not a person', async () => {
  tables = fresh();
  assert.deepEqual(errors(await gate('member-1', [PERSON_MINE, PERSON_THEIRS, ACC_MINE], 'person')), {
    [PERSON_MINE]: 'ok', [PERSON_THEIRS]: 'not_yours', [ACC_MINE]: 'not_found',
  });
});
