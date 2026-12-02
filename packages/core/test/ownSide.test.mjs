// One of us under another address (GET-1159): an address on file for a member is them; the same
// full name is treated as them and asked; anything looser is only proposed.
//
// Run: node --test packages/core/test/ownSide.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ownSideMatch, normalizePersonName, getInternalIdentities } from '../dist/db/teamMembers.js';

const members = [
  { userId: 'u-ren', name: 'Ren Ashby', emails: ['ren@fernpoint.example', 'ren.ashby@mail.example'] },
  { userId: 'u-ida', name: 'Ida Sølvberg', emails: ['ida@fernpoint.example'] },
];

test('an address on file is them; the same full name is them, to be confirmed', () => {
  assert.deepEqual(ownSideMatch({ name: 'R. Ashby', email: 'Ren.Ashby@mail.example' }, members), { userId: 'u-ren', how: 'address' });
  assert.deepEqual(ownSideMatch({ name: 'ren  ashby', email: 'ren@other.example' }, members), { userId: 'u-ren', how: 'name' });
  assert.deepEqual(ownSideMatch({ name: 'Ida Solvberg' }, members), { userId: 'u-ida', how: 'name' }, 'accents do not matter');
});

test('anything looser only proposes; a first name alone is nobody', () => {
  assert.deepEqual(ownSideMatch({ name: 'Ren J. Ashby' }, members), { userId: 'u-ren', how: 'fuzzy' });
  assert.deepEqual(ownSideMatch({ name: 'Ren Calloway', email: 'ren@calloway.example' }, members), { userId: 'u-ren', how: 'fuzzy' }, 'same first name and same address before the @');
  assert.equal(ownSideMatch({ name: 'Ren' }, members), null);
  assert.equal(ownSideMatch({ name: 'Mira Holt', email: 'mira@holt.example' }, members), null);
  assert.equal(normalizePersonName('  Ren-Ashby '), 'ren ashby');
});

test("a member's confirmed addresses count as theirs, beside logins and mailboxes", async () => {
  const tables = {
    workspace_members: [{ user_id: 'u-ren', users: { email: 'ren@fernpoint.example', name: 'Ren Ashby' } }],
    workflow_provider_connections: [], workspace_linkedin_connections: [],
    member_addresses: [{ user_id: 'u-ren', email: 'ren.ashby@mail.example' }],
  };
  const db = { from: (t) => { const q = { select: () => q, eq: () => q, then: (r, j) => Promise.resolve({ data: tables[t], error: null }).then(r, j) }; return q; } };
  const ids = await getInternalIdentities(db, 'ws');
  assert.deepEqual(ids.map(i => i.value), ['ren@fernpoint.example', 'ren.ashby@mail.example']);
  // No table yet: the rest still come back.
  delete tables.member_addresses;
  const db2 = { from: (t) => { const q = { select: () => q, eq: () => q, then: (r, j) => Promise.resolve(t === 'member_addresses' ? { data: null, error: { code: '42P01' } } : { data: tables[t], error: null }).then(r, j) }; return q; } };
  assert.equal((await getInternalIdentities(db2, 'ws')).length, 1);
});

// GET-1166: the founder's own record sat in Routing as a prospect because his account name is his
// login handle ("renashby"), one word, so no full name could ever equal it.
test('a member whose name is a login handle: the same name written out is them', () => {
  const handle = [{ userId: 'u-ren', name: 'renashby', emails: ['renashby@mail.example'] }];
  assert.deepEqual(ownSideMatch({ name: 'Ren Ashby', email: 'ren-ashby@other.example' }, handle), { userId: 'u-ren', how: 'name' });
  const noName = [{ userId: 'u-ren', name: null, emails: ['renashby@mail.example'] }];
  assert.deepEqual(ownSideMatch({ name: 'Ren Ashby' }, noName), { userId: 'u-ren', how: 'name' }, 'the login address spells the name');
  assert.equal(ownSideMatch({ name: 'Ren' }, handle), null, 'a first name alone is still nobody');
  assert.equal(ownSideMatch({ name: 'Ren Ashbyson' }, handle), null);
  assert.equal(ownSideMatch({ name: 'Al Bo', email: 'x@y.example' }, [{ userId: 'u', name: 'albo', emails: [] }]), null, 'too short to be sure');
});
