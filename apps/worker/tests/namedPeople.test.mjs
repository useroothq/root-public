// Someone you only ever met on a call (GET-1087): a name you set makes them a person, and a nickname
// finds the person you already have.
//
// Run: node --test apps/worker/tests/namedPeople.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ENCRYPTION_KEY = 'd'.repeat(64);
const { fakeDb } = await import('./fakeDb.mjs');
const { resolveMeetingContacts } = await import('../src/utils/resolveMeeting.mjs');

const WS = 'ws-1';
const base = { startTime: '2026-10-30T17:00:00Z', title: 'Call', source: 'wispr', createMissing: true };
const person = (id, first_name, last_name, email = null) => ({ id, workspace_id: WS, first_name, last_name, email });

test('a full name you set, with no address, becomes a person', async () => {
  const db = fakeDb({ contacts: [], entities: [], entity_identifiers: [] });
  const got = await resolveMeetingContacts(db, WS, { ...base, speakerNames: ['Tove Sand'], namedPeople: ['Tove Sand'] });
  assert.equal(got.length, 1);
  assert.equal(got[0].first_name, 'Tove');
  assert.equal(got[0].last_name, 'Sand');
  assert.equal(db.tables.contacts.length, 1);
});

test('a nickname you already have is that person, not a second one', async () => {
  const db = fakeDb({ contacts: [person('c1', 'Dom', 'Sand', 'dom@x.example')], entities: [], entity_identifiers: [] });
  const got = await resolveMeetingContacts(db, WS, { ...base, speakerNames: ['Dominic Sand'], namedPeople: ['Dominic Sand'] });
  assert.deepEqual(got.map(c => c.id), ['c1']);
  assert.equal(db.tables.contacts.length, 1);
});

test('a name only heard in a transcript creates nobody', async () => {
  const db = fakeDb({ contacts: [], entities: [], entity_identifiers: [] });
  const got = await resolveMeetingContacts(db, WS, { ...base, speakerNames: ['Heard Name'], namedPeople: [] });
  assert.equal(got.length, 0);
  assert.equal(db.tables.contacts.length, 0);
});

test('two people of that name: we do not pick one', async () => {
  const db = fakeDb({ contacts: [person('a', 'Tove', 'Sand', 'a@x.example'), person('b', 'Tove', 'Sand', 'b@y.example')], entities: [], entity_identifiers: [] });
  const got = await resolveMeetingContacts(db, WS, { ...base, speakerNames: ['Tove Sand'], namedPeople: ['Tove Sand'] });
  assert.equal(got.length, 0);
  assert.equal(db.tables.contacts.length, 2);
});
