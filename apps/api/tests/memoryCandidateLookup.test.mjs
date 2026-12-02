// loadResolutionPool's candidate lookup (GET-1152) against the real query builder, on an in-process
// fake PostgREST: a domain-only company is found by its label, a spelling variant of a person is
// found, a contact the reader met carries "met:", personal stays private, and the query count is the
// same for one spoken name as for forty. Invented names throughout; no database, no model.
//
// Run: cd apps/api && node --test tests/memoryCandidateLookup.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';

const { db } = await import('./fakeRestTables.mjs');
const { forgetPrivateIds, getSupabaseClient, loadResolutionPool } = await import('@useroothq/core');

// Count every request the pool makes.
const calls = [];
const fakeFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const s = String(url);
  if (s.startsWith('http://fake-supabase.test')) calls.push(new URL(s).pathname.replace('/rest/v1/', ''));
  return fakeFetch(url, init);
};

const WS = '11111111-1111-4111-8111-111111111111';
const ME = '55555555-5555-4555-8555-555555555555';
const MATE = '66666666-6666-4666-8666-666666666666';
const FERN = 'a0000000-0000-4000-8000-00000000000f';
const SALT = 'a0000000-0000-4000-8000-0000000000a5';
const HARBOR = 'a0000000-0000-4000-8000-00000000000a';
const SECRET = 'a0000000-0000-4000-8000-0000000000ee';   // a teammate's personal company
const ALEX = 'd0000000-0000-4000-8000-00000000000a';
const KATRIN = 'd0000000-0000-4000-8000-00000000000b';
const NOCO = 'd0000000-0000-4000-8000-00000000000c';     // no company on file, a company email
const ATSECRET = 'd0000000-0000-4000-8000-00000000000d'; // works at the teammate's personal company

beforeEach(() => {
  forgetPrivateIds();
  calls.length = 0;
  db.rpc.private_entity_ids = ({ p_viewer }) => (p_viewer === ME ? [{ entity_id: SECRET, kind: 'company' }] : []);
  db.tables = {
    entity_aliases: [],
    claims: [],
    memory_mentions: [],
    companies: [
      { id: FERN, workspace_id: WS, name: null, domain: 'fernway.io' },
      { id: SALT, workspace_id: WS, name: null, domain: 'saltmerecap.co.uk' },
      { id: HARBOR, workspace_id: WS, name: 'Harborline', domain: 'harborline.example' },
      { id: SECRET, workspace_id: WS, name: 'Quietwater', domain: 'quietwater.example' },
    ],
    contacts: [
      { id: ALEX, workspace_id: WS, first_name: 'Alex', last_name: 'Moor', job_title: 'CFO', company: 'Harborline', company_id: HARBOR, email: 'alex@harborline.example' },
      { id: KATRIN, workspace_id: WS, first_name: 'Katrin', last_name: 'Vale', company: null, company_id: null, email: 'katrin@fernway.io' },
      { id: NOCO, workspace_id: WS, first_name: 'Katalin', last_name: 'Dunn', company: null, company_id: null, email: 'kathy@gmail.com' },
      { id: ATSECRET, workspace_id: WS, first_name: 'Aleksa', last_name: 'Ray', company: 'Quietwater', company_id: SECRET, email: 'aleksa@quietwater.example' },
    ],
    observations: [
      // My calls with Alex, newest first after sorting; a teammate's call with Alex; an email, not a call.
      { id: 'o1', workspace_id: WS, entity_id: ALEX, owner_user_id: ME, property: 'interaction.meeting_held', value: { description: 'Meeting: Renewal sync' }, observed_at: '2026-10-01T10:00:00Z' },
      { id: 'o2', workspace_id: WS, entity_id: ALEX, owner_user_id: ME, property: 'interaction.call', value: { description: 'Meeting recorded' }, observed_at: '2026-09-12T10:00:00Z' },
      { id: 'o3', workspace_id: WS, entity_id: ALEX, owner_user_id: MATE, property: 'interaction.meeting_held', value: { description: 'Meeting: Board prep' }, observed_at: '2026-10-20T10:00:00Z' },
      { id: 'o4', workspace_id: WS, entity_id: ALEX, owner_user_id: ME, property: 'interaction.email_sent', value: { description: 'Pricing follow-up' }, observed_at: '2026-10-25T10:00:00Z' },
      // A call with someone at the teammate's personal company: never shown.
      { id: 'o5', workspace_id: WS, entity_id: ATSECRET, owner_user_id: ME, property: 'interaction.meeting_held', value: { description: 'Meeting: Quietwater intro' }, observed_at: '2026-10-02T10:00:00Z' },
    ],
  };
});

const pool = (names, over = {}) => loadResolutionPool(getSupabaseClient(), WS, {
  names: names.map(([name, kind]) => ({ name, kind })), scopeEntityIds: [], ownerUserId: ME, ...over,
});
const byId = (p, id) => p.profiles.find(x => x.id === id);

test('a domain-only company is found by its label, and by the start of a longer one', async () => {
  const p = await pool([['Fernway', 'company'], ['Saltmere', 'company']]);
  assert.equal(byId(p, FERN)?.line, 'company · Fernway (name from domain) · fernway.io');
  assert.equal(byId(p, SALT)?.name, 'Saltmerecap');
  assert.equal(byId(p, SALT)?.nameDerived, true);
  assert.ok(!byId(p, HARBOR), 'an unrelated company is not read into the pool');
  assert.deepEqual(p.truncatedNames, []);
  // Never stored: the pool writes nothing.
  assert.equal(db.tables.companies.find(c => c.id === FERN).name, null);
});

test('a spelling variant of a person is found: "Aleks" → Alex Moor, "Kathryn" → Katrin Vale', async () => {
  const p = await pool([['Aleks', 'person'], ['Kathryn', 'person']]);
  assert.ok(byId(p, ALEX), 'Alex Moor');
  assert.ok(byId(p, KATRIN), 'Katrin Vale');
  // Sharing the first three letters is a search, not a match: Katalin Dunn is read and dropped.
  assert.ok(!byId(p, NOCO));
});

test('"met:" from my own calls with them, newest first; never a teammate\'s call, never an email', async () => {
  const p = await pool([['Alex', 'person']]);
  assert.equal(byId(p, ALEX).line, 'person · Alex Moor · CFO · Harborline · met: Renewal sync 2026-10-01; 2026-09-12');
  assert.ok(!byId(p, ALEX).line.includes('Board prep'));
  assert.ok(!byId(p, ALEX).line.includes('Pricing'));
  // No owner: nobody to have met them.
  const shared = await pool([['Alex', 'person']], { ownerUserId: null });
  assert.ok(!byId(shared, ALEX).line.includes('met:'));
});

test('a profile skips the pipeline\'s bookkeeping: topics are what was said, "met:" is one line per day', async () => {
  const claim = (property, value, at) => ({ workspace_id: WS, entity_id: ALEX, property, value, invalid_at: null, last_observed_at: at });
  db.tables.claims = [
    claim('note.n1', { label: 'Offered to help', source: 'signal_extraction', content: 'Alex offered to help with the board deck' }, '2026-10-01T00:00:00Z'),
    claim('note.n2', { source: 'identity_resolution', content: 'Linked this meeting (recorder) by transcript speaker' }, '2026-10-02T00:00:00Z'),
    // Newer than the note, and none of them about Alex.
    ...['noema.read', 'noema.skip'].map(p => claim(p, { at: '2026-11-03' }, '2026-11-03T00:00:00Z')),
    ...['memory_summary', 'summary_generated_at', 'first_seen_at', 'source'].map(p => claim(p, 'x', '2026-11-03T00:00:00Z')),
  ];
  // The same call from two recorders, one titled with its status.
  db.tables.observations.push({ id: 'o6', workspace_id: WS, entity_id: ALEX, owner_user_id: ME, property: 'interaction.meeting_held', value: { description: 'Renewal sync (Held)' }, observed_at: '2026-10-01T10:30:00Z' });
  const p = await pool([['Alex', 'person']]);
  assert.equal(byId(p, ALEX).line, 'person · Alex Moor · CFO · Harborline · met: Renewal sync 2026-10-01; 2026-09-12 · recent: Offered to help');
});

test('no company on file: the email domain\'s label, marked; a free mailbox gives nothing', async () => {
  const p = await pool([['Katrin', 'person'], ['Katalin', 'person']]);
  assert.equal(byId(p, KATRIN).line, 'person · Katrin Vale · Fernway (from email)');
  assert.equal(byId(p, NOCO).line, 'person · Katalin Dunn');
});

test('someone at a teammate\'s personal company: no company, no email label, "met:" by date only', async () => {
  const p = await pool([['Aleksa', 'person']]);
  const a = byId(p, ATSECRET);
  assert.ok(a);
  assert.equal(a.company, null);
  assert.ok(!/Quietwater/i.test(a.line), a.line);
  assert.equal(a.line, 'person · Aleksa Ray · met: 2026-10-02');
});

test('no N+1: one spoken name and forty make the same number of requests', async () => {
  await pool([['Aleks', 'person'], ['Fernway', 'company']]);
  const few = [...calls];
  calls.length = 0;
  forgetPrivateIds();
  const many = Array.from({ length: 20 }, (_, i) => [[`Aleks${'x'.repeat(i)}`, 'person'], [`Fern${'w'.repeat(i)}ay`, 'company']]).flat();
  await pool(many);
  assert.equal(many.length, 40);
  assert.deepEqual(calls.filter(c => c === 'contacts' || c === 'companies' || c === 'observations').length,
    few.filter(c => c === 'contacts' || c === 'companies' || c === 'observations').length);
  assert.equal(calls.length, few.length, `${few.join(',')} vs ${calls.join(',')}`);
  // One name query per kind.
  assert.ok(calls.length <= 12, calls.join(','));
});
