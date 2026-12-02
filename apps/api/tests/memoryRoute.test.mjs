// GET /api/memory/:entityId (GET-1152): a record's mentions, newest first, with source, why, quote,
// lines and tier. A personal row is its owner's only; hypotheticals and unresolved rows never show;
// a company rolls up its people's; the Calls filter reads calls. Invented names throughout.
//
// Run: cd apps/api && node --test tests/memoryRoute.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.SELF_HOSTED = 'true';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_JWT_SECRET = 'memory-route-secret-memory-route-secret';
process.env.OPENAI_API_KEY = 'test';

const { db } = await import('./fakeRestTables.mjs');
const { default: express } = await import('express');
const { forgetPrivateIds } = await import('@useroothq/core');
const { memoryApiRouter, memoryRowOut } = await import('../src/routes/api/memory.mjs');
const { memoryForEntity } = await import('./memoryFakes.mjs');

const WS = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const HARBOR = 'a0000000-0000-4000-8000-00000000000a';
const THEA = 'd0000000-0000-4000-8000-00000000000d';
const ME = '55555555-5555-4555-8555-555555555555';
const MATE = '66666666-6666-4666-8666-666666666666';
const OUTSIDER = '88888888-8888-4888-8888-888888888888';
const OLD_HARBOR = 'b0000000-0000-4000-8000-00000000000b';   // merged into HARBOR
const ROWAN = 'e0000000-0000-4000-8000-00000000000e';        // another person at HARBOR

const app = express();
app.use('/api/memory', memoryApiRouter);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
server.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });

const row = (id, over) => ({
  id, workspace_id: WS, owner_user_id: ME, source_kind: 'meeting', source_id: `source://wispr/${id}`, document_id: null, channel: 'call',
  source_title: 'Co-founder sync', spoken_name: 'Harborline', mention_kind: 'company', quote: 'Harborline wants the pilot extended',
  why: 'Pilot extension', share: 'main', speaker: 'Avery', speaker_uncertain: false, line_start: 4, line_end: 4,
  said_at: '2026-11-01T10:00:00Z', happened_at: null, standing: 'first_hand', visibility: 'personal', sensitive: false,
  resolved_entity_id: HARBOR, tier: 'linked', method: 'judge', evidence: 'Harborline wants', confidence: 0.9, created_at: '2026-11-01T10:05:00Z', ...over,
});

beforeEach(() => {
  forgetPrivateIds();
  db.rpc.private_entity_ids = () => [];
  db.rpc.memory_for_entity = memoryForEntity(db);
  db.tables = {
    workspaces: [{ id: WS, team_id: TEAM, open_account_visibility: null }],
    teams: [{ id: TEAM }],
    users: [ME, MATE, OUTSIDER].map((id) => ({ id, supabase_user_id: id, email: `${id}@example.com`, team_id: TEAM, team: { id: TEAM } })),
    workspace_members: [{ workspace_id: WS, user_id: ME, role: 'member' }, { workspace_id: WS, user_id: MATE, role: 'admin' }],
    entities: [
      { id: HARBOR, workspace_id: WS, type: 'company', status: 'active' },
      { id: THEA, workspace_id: WS, type: 'person', status: 'active' },
      { id: ROWAN, workspace_id: WS, type: 'person', status: 'active' },
      { id: OLD_HARBOR, workspace_id: WS, type: 'company', status: 'merged', merged_into: HARBOR },
    ],
    contacts: [{ id: THEA, workspace_id: WS, first_name: 'Thea', last_name: 'Rask', company_id: HARBOR }],
    claims: [],
    relationships: [
      { id: 'r1', workspace_id: WS, from_entity_id: THEA, to_entity_id: HARBOR, type: 'works_at', valid_to: null },
      { id: 'r2', workspace_id: WS, from_entity_id: ROWAN, to_entity_id: HARBOR, type: 'works_at', valid_to: null },
    ],
    memory_mentions: [
      row('m1', {}),
      row('m2', { visibility: 'shared', owner_user_id: MATE, said_at: '2026-11-02T10:00:00Z', share: 'aside', why: 'Named as a reference', quote: 'ask Harborline' }),
      row('m3', { owner_user_id: MATE, said_at: '2026-11-03T09:00:00Z', quote: 'only my teammate may read this' }),
      row('m4', { standing: 'hypothetical', said_at: '2026-11-03T10:00:00Z', quote: "let's say Harborline" }),
      row('m5', { tier: 'unresolved', resolved_entity_id: HARBOR, quote: 'not a link' }),
      row('m6', { resolved_entity_id: THEA, mention_kind: 'person', spoken_name: 'Tia', tier: 'probably', said_at: '2026-10-30T10:00:00Z', quote: 'Tia, their CRO, wants the draft' }),
      row('m7', { channel: 'email', source_kind: 'activity', said_at: '2026-10-29T10:00:00Z', quote: 'by email' }),
      // On the record that was merged into Harborline, and on a person outside a member's book.
      row('m8', { resolved_entity_id: OLD_HARBOR, said_at: '2026-10-28T10:00:00Z', quote: 'before the merge' }),
      row('m9', { resolved_entity_id: ROWAN, mention_kind: 'person', spoken_name: 'Rowan', visibility: 'shared', owner_user_id: MATE, said_at: '2026-10-27T10:00:00Z', quote: 'Rowan wants the export' }),
    ],
  };
});

const as = async (user) => {
  const jwt = await new SignJWT({ role: 'authenticated', email: `${user}@example.com` })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(user).setAudience('authenticated').setExpirationTime('5m')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET));
  return { authorization: `Bearer ${jwt}` };
};
const get = async (path, user = ME) => {
  const r = await fetch(base + path, { headers: await as(user) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

test('the owner reads their personal rows and the team\'s shared ones, newest first, with a company\'s people rolled up', async () => {
  const r = await get(`/api/memory/${HARBOR}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.rows.map(x => x.id), ['m2', 'm1', 'm6', 'm7', 'm8', 'm9']);
  const m2 = r.body.rows[0];
  assert.deepEqual(m2.source, { kind: 'meeting', id: 'source://wispr/m2', channel: 'call', title: 'Co-founder sync', document_id: null });
  assert.deepEqual([m2.share, m2.why, m2.quote, m2.lines, m2.tier], ['aside', 'Named as a reference', 'ask Harborline', { start: 4, end: 4 }, 'linked']);
  assert.equal(r.body.rows[2].tier, 'probably');
  assert.equal(r.body.rows[2].about_entity_id, THEA);
});

test('a teammate\'s personal row never shows, not even to an admin; a hypothetical or unresolved one never shows', async () => {
  const mine = await get(`/api/memory/${HARBOR}`);
  assert.ok(!JSON.stringify(mine.body).includes('only my teammate may read this'));
  assert.ok(!JSON.stringify(mine.body).includes("let's say"));
  assert.ok(!JSON.stringify(mine.body).includes('not a link'));
  const admin = await get(`/api/memory/${HARBOR}`, MATE);
  assert.deepEqual(admin.body.rows.map(x => x.id), ['m3', 'm2', 'm9']);
});

test('the Calls filter reads calls only; a bad filter is refused', async () => {
  assert.deepEqual((await get(`/api/memory/${HARBOR}?filter=calls`)).body.rows.map(x => x.id), ['m2', 'm1', 'm6', 'm8', 'm9']);
  assert.deepEqual((await get(`/api/memory/${HARBOR}?filter=email`)).body.rows.map(x => x.id), ['m7']);
  assert.equal((await get(`/api/memory/${HARBOR}?filter=nope`)).status, 400);
});

test('a person reads only their own mentions', async () => {
  assert.deepEqual((await get(`/api/memory/${THEA}`)).body.rows.map(x => x.id), ['m6']);
});

test('a record you may not open, or a workspace you are not in, is a 404', async () => {
  db.rpc.private_entity_ids = () => [{ entity_id: HARBOR, kind: 'account' }];
  assert.equal((await get(`/api/memory/${HARBOR}`)).status, 404);
  assert.equal((await get(`/api/memory/${THEA}`, OUTSIDER)).status, 404);
  assert.equal((await get('/api/memory/not-a-uuid')).status, 400);
});

test('an uncertain speaker is not named', () => {
  assert.equal(memoryRowOut(row('x', { speaker_uncertain: true })).speaker, null);
  assert.equal(memoryRowOut(row('x', { line_start: null })).lines, null);
});

test('a merged record reads as the one it was merged into', async () => {
  const r = await get(`/api/memory/${OLD_HARBOR}`);
  assert.equal(r.status, 200);
  assert.equal(r.body.entity_id, HARBOR);
  assert.ok(r.body.rows.some(x => x.id === 'm8'));
});

test('the roll-up leaves out people the reader may not see', async () => {
  // A teammate's personal person.
  db.rpc.private_entity_ids = () => [{ entity_id: ROWAN, kind: 'person' }];
  assert.ok(!(await get(`/api/memory/${HARBOR}`)).body.rows.some(x => x.id === 'm9'));
  // A closed workspace: a member whose book holds Harborline (they own it) but not Rowan.
  forgetPrivateIds();
  db.rpc.private_entity_ids = () => [];
  db.tables.workspaces[0].open_account_visibility = false;
  db.tables.claims.push({ id: 'o1', workspace_id: WS, entity_id: HARBOR, property: 'relationship_owner', value: { primary: ME, members: [] }, invalid_at: null });
  db.tables.claims.push({ id: 'o2', workspace_id: WS, entity_id: THEA, property: 'relationship_owner', value: { primary: ME, members: [] }, invalid_at: null });
  const r = await get(`/api/memory/${HARBOR}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const ids = r.body.rows.map(x => x.id);
  assert.ok(!ids.includes('m9'), 'Rowan is outside the member\'s book');
  assert.ok(ids.includes('m6'), 'Thea is inside it');
});
