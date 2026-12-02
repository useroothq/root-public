// A person's email addresses, edited on their record (GET-1358): add, change, remove, mark the
// primary, and the identity rule: an address that is someone else's is refused with who holds it,
// never moved. Against the real supabase-js over the in-memory PostgREST stand-in.
//
// Run: cd apps/api && node --test tests/contactEmails.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { startFakePostgrest } from './fakePostgrest.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const AVERY = 'b0000000-0000-4000-8000-000000000001';
const LENA = 'b0000000-0000-4000-8000-000000000002';
const OLD_AVERY = 'b0000000-0000-4000-8000-000000000003';   // merged into Avery

const ident = (entity_id, value, extra = {}) => ({ id: `${entity_id}:${value}`, workspace_id: WS, entity_id, kind: 'email', value, status: 'active', first_seen_at: '2026-01-01T00:00:00Z', is_primary: false, ...extra });
let tables;
const fresh = () => ({
  entities: [
    { id: AVERY, workspace_id: WS, type: 'person', status: 'active', merged_into: null },
    { id: LENA, workspace_id: WS, type: 'person', status: 'active', merged_into: null },
    { id: OLD_AVERY, workspace_id: WS, type: 'person', status: 'merged', merged_into: AVERY },
  ],
  contacts: [
    { id: AVERY, workspace_id: WS, first_name: 'Avery', last_name: 'Holt', email: 'avery@harborline.example' },
    { id: LENA, workspace_id: WS, first_name: 'Lena', last_name: 'Ward', email: 'lena@fernpoint.example' },
  ],
  companies: [],
  entity_identifiers: [
    ident(AVERY, 'avery@harborline.example', { is_primary: true }),
    ident(LENA, 'lena@fernpoint.example'),
    ident(OLD_AVERY, 'a.holt@harborline.example'),
  ],
});

let pgrest, lib, db;
before(async () => {
  tables = fresh();
  pgrest = await startFakePostgrest(() => tables);
  lib = await import('../src/lib/contactEmails.mjs');
  const { getSupabaseClient } = await import('@useroothq/core');
  db = getSupabaseClient();
});
after(async () => { await pgrest?.close(); });

const active = (id) => tables.entity_identifiers.filter(r => r.entity_id === id && r.status === 'active').map(r => r.value).sort();

test('orderEmails puts the flagged primary first, else the oldest', () => {
  const rows = [
    { value: 'b@x.example', first_seen_at: '2026-02-01', is_primary: false },
    { value: 'a@x.example', first_seen_at: '2026-01-01', is_primary: false },
    { value: 'c@x.example', first_seen_at: '2026-03-01', is_primary: true },
  ];
  assert.deepEqual(lib.orderEmails(rows), [
    { email: 'c@x.example', primary: true }, { email: 'a@x.example', primary: false }, { email: 'b@x.example', primary: false },
  ]);
  assert.equal(lib.orderEmails(rows.map(r => ({ ...r, is_primary: undefined })))[0].email, 'a@x.example');
  assert.deepEqual(lib.orderEmails([]), []);
});

test('lists the primary first', async () => {
  tables = fresh();
  assert.deepEqual(await lib.listEmails(db, WS, AVERY), [{ email: 'avery@harborline.example', primary: true }]);
});

test('adds a second address, lowercased, and keeps the primary', async () => {
  tables = fresh();
  const r = await lib.addEmail(db, WS, AVERY, '  Avery.Holt@Gmail.example ');
  assert.equal(r.status, 200);
  assert.deepEqual(active(AVERY), ['avery.holt@gmail.example', 'avery@harborline.example']);
  assert.equal(r.body.emails[0].email, 'avery@harborline.example');
  assert.equal(r.body.emails[0].primary, true);
});

test('refuses an address that is someone else\'s, says whose, and moves nothing', async () => {
  tables = fresh();
  const r = await lib.addEmail(db, WS, AVERY, 'lena@fernpoint.example');
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'email_belongs_to_other');
  assert.deepEqual(r.body.other, { id: LENA, name: 'Lena Ward' });
  assert.deepEqual(active(LENA), ['lena@fernpoint.example']);
  assert.deepEqual(active(AVERY), ['avery@harborline.example']);
});

test('an address left on a record merged into this one is taken back', async () => {
  tables = fresh();
  const r = await lib.addEmail(db, WS, AVERY, 'a.holt@harborline.example');
  assert.equal(r.status, 200);
  assert.deepEqual(active(AVERY), ['a.holt@harborline.example', 'avery@harborline.example']);
  assert.deepEqual(active(OLD_AVERY), []);
});

test('refuses a malformed address', async () => {
  tables = fresh();
  assert.equal((await lib.addEmail(db, WS, AVERY, 'not an email')).body.error, 'invalid_email_format');
  assert.equal((await lib.addEmail(db, WS, AVERY, 'a@b.example, c@d.example')).status, 400);
});

test('marks another address the primary', async () => {
  tables = fresh();
  await lib.addEmail(db, WS, AVERY, 'avery@gmail.example');
  const r = await lib.setPrimaryEmail(db, WS, AVERY, 'avery@gmail.example');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.emails.map(e => [e.email, e.primary]), [['avery@gmail.example', true], ['avery@harborline.example', false]]);
  assert.equal(tables.entity_identifiers.filter(x => x.entity_id === AVERY && x.is_primary).length, 1);
  assert.equal((await lib.setPrimaryEmail(db, WS, AVERY, 'lena@fernpoint.example')).status, 404);
});

test('changing the primary address keeps it primary and retires the old one', async () => {
  tables = fresh();
  await lib.addEmail(db, WS, AVERY, 'avery@gmail.example');
  const r = await lib.changeEmail(db, WS, AVERY, 'avery@harborline.example', 'avery@lumen.example');
  assert.equal(r.status, 200);
  assert.deepEqual(active(AVERY), ['avery@gmail.example', 'avery@lumen.example']);
  assert.equal(r.body.emails[0].email, 'avery@lumen.example');
  assert.equal(r.body.emails[0].primary, true);
  const old = tables.entity_identifiers.find(x => x.entity_id === AVERY && x.value === 'avery@harborline.example');
  assert.equal(old.status, 'retired');
  assert.equal(old.is_primary, false);
});

test('changing to someone else\'s address is refused and changes nothing', async () => {
  tables = fresh();
  const r = await lib.changeEmail(db, WS, AVERY, 'avery@harborline.example', 'lena@fernpoint.example');
  assert.equal(r.status, 409);
  assert.deepEqual(active(AVERY), ['avery@harborline.example']);
});

test('removing the primary hands it to the one left; removing is a retire, not a delete', async () => {
  tables = fresh();
  await lib.addEmail(db, WS, AVERY, 'avery@gmail.example');
  const r = await lib.removeEmail(db, WS, AVERY, 'avery@harborline.example');
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.emails, [{ email: 'avery@gmail.example', primary: true }]);
  assert.ok(tables.entity_identifiers.some(x => x.value === 'avery@harborline.example' && x.status === 'retired'));
  assert.equal((await lib.removeEmail(db, WS, AVERY, 'nobody@x.example')).status, 404);
});

test('a person with no address gets the first one added as the primary', async () => {
  tables = fresh();
  await lib.removeEmail(db, WS, AVERY, 'avery@harborline.example');
  const r = await lib.addEmail(db, WS, AVERY, 'avery@lumen.example');
  assert.deepEqual(r.body.emails, [{ email: 'avery@lumen.example', primary: true }]);
});
