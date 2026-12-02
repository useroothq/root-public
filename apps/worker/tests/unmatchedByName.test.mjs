// A parked call that names exactly one person we have is linked to them (GET-1166). No match, two
// records of the name, a first name alone, or the recorder's own name: it stays parked.
//
// Run: node --test apps/worker/tests/unmatchedByName.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ENCRYPTION_KEY = 'd'.repeat(64);
const { fakeDb } = await import('./fakeDb.mjs');
const { uniqueNameMatch, fullNameOf, matchUnresolvedByName } = await import('../src/workers/unmatchedByName.mjs');

const WS = 'ws-1';
const c = (id, first_name, last_name, email = null) => ({ id, workspace_id: WS, first_name, last_name, email });

test('a full name, case and spacing aside, is one contact', () => {
  assert.equal(uniqueNameMatch(['  tove   SAND '], [c('a', 'Tove', 'Sand'), c('b', 'Tove', 'Sandvik')]), 'a');
  assert.equal(fullNameOf('Tove'), null, 'a first name alone is not enough');
  assert.equal(uniqueNameMatch(['Tove'], [c('a', 'Tove', 'Sand')]), null);
});

test('two records of the name, or no record: no match', () => {
  assert.equal(uniqueNameMatch(['Tove Sand'], [c('a', 'Tove', 'Sand'), c('b', 'Tove', 'Sand')]), null);
  assert.equal(uniqueNameMatch(['Tove Sand'], [c('b', 'Jo', 'Lind')]), null);
  assert.equal(uniqueNameMatch(['Tove Sand', 'Jo Lind'], [c('a', 'Tove', 'Sand'), c('b', 'Jo', 'Lind')]), null, 'two people: not one call to one person');
});

const row = (id, names, emails = []) => ({ id, workspace_id: WS, source: 'wispr', external_id: `m-${id}`, detected_names: names, detected_emails: emails, status: 'pending' });

test('the sweep links what matches, through the re-ingest, and leaves the rest parked', async () => {
  const db = fakeDb({
    contacts: [c('tove', 'Tove', 'Sand', 'tove@mail.example'), c('me', 'Wren', 'Lund', 'wren@other.example'), c('d1', 'Jo', 'Lind'), c('d2', 'Jo', 'Lind')],
    unresolved_ingest: [row('1', ['Tove Sand']), row('2', ['Jo Lind']), row('3', ['Wren Lund']), row('4', ['Tove Sand'], ['x@y.example']), row('5', [])],
  });
  const ran = [];
  const out = await matchUnresolvedByName({ supabase: db, deps: {
    reingest: { wispr: (id, entityId) => [async () => { ran.push([id, entityId]); return { logged: 1 }; }, {}] },
    mayRead: async () => ({ allowed: true }),
    loadMembers: async () => [{ userId: 'u-1', name: 'Wren Lund', emails: ['wren@mail.example'] }],
  } });
  assert.deepEqual(ran, [['m-1', 'tove']]);
  assert.deepEqual(out.map(o => [o.id, o.entity_id, o.linked]), [['1', 'tove', true]]);
  const status = Object.fromEntries(db.tables.unresolved_ingest.map(r => [r.id, r.status]));
  assert.deepEqual(status, { 1: 'resolved', 2: 'pending', 3: 'pending', 4: 'pending', 5: 'pending' });
  assert.equal(db.tables.unresolved_ingest[0].resolved_entity_id, 'tove');
});

test('a dry run only reports', async () => {
  const db = fakeDb({ contacts: [c('tove', 'Tove', 'Sand')], unresolved_ingest: [row('1', ['Tove Sand'])] });
  const out = await matchUnresolvedByName({ supabase: db, apply: false, deps: { reingest: { wispr: () => { throw new Error('must not run'); } }, loadMembers: async () => [] } });
  assert.deepEqual(out.map(o => o.entity_id), ['tove']);
  assert.equal(db.tables.unresolved_ingest[0].status, 'pending');
});
