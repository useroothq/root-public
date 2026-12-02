// POST /api/memory/:mentionId/confirm and GET /api/memory/review (GET-1152): a person settles who a
// mention means. Yes links it and stores a scoped alias, so the same spoken name resolves without a
// judge next time on that account; "Not them" unlinks it and writes nothing that links it back. Only
// the mention's owner may answer, only onto a record of the same kind they may open, never a joke.
// The review list offers only records the caller may open. Invented names throughout.
//
// The "Not them" carry-forward across a re-read of the source is SQL (replace_memory_mentions): see
// packages/core/test/memorySql.test.mjs.
//
// Run: cd apps/api && node --test tests/memoryConfirm.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.SELF_HOSTED = 'true';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_JWT_SECRET = 'memory-confirm-secret-memory-confirm-secret';
process.env.OPENAI_API_KEY = 'test';

const { db } = await import('./fakeRestTables.mjs');
const { default: express } = await import('express');
const { forgetPrivateIds, getSupabaseClient, loadResolutionPool, resolveMentions } = await import('@useroothq/core');
const { memoryApiRouter } = await import('../src/routes/api/memory.mjs');
const { memoryForEntity } = await import('./memoryFakes.mjs');

const WS = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const HARBOR = 'a0000000-0000-4000-8000-00000000000a';
const FERN = 'a0000000-0000-4000-8000-00000000000f';
const THEA = 'd0000000-0000-4000-8000-00000000000d';
const THEO = 'd0000000-0000-4000-8000-0000000000e0';
const PRIV = 'd0000000-0000-4000-8000-0000000000f0';   // Tia Pell: the teammate's personal record
const ME = '55555555-5555-4555-8555-555555555555';
const MATE = '66666666-6666-4666-8666-666666666666';
const M = (n) => `90000000-0000-4000-8000-00000000000${n}`;

const app = express();
app.use(express.json());
app.use('/api/memory', memoryApiRouter);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
server.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });

const mention = (id, over) => ({
  id, workspace_id: WS, owner_user_id: ME, source_kind: 'meeting', source_id: 'source://wispr/s1', document_id: null, channel: 'call',
  source_title: 'Renewal sync', spoken_name: 'Tia', mention_kind: 'person', quote: 'Tia wants the renewal draft', why: 'Owns the renewal',
  share: 'main', speaker: 'Avery', speaker_uncertain: false, line_start: 3, line_end: 3, said_at: '2026-11-01T10:00:00Z', happened_at: null,
  standing: 'first_hand', visibility: 'personal', sensitive: false, resolved_entity_id: null, tier: 'unresolved', method: 'none',
  evidence: null, confidence: null, rejected_entity_ids: [], created_at: '2026-11-01T10:05:00Z', ...over,
});

let hiddenFromMe;
beforeEach(() => {
  forgetPrivateIds();
  hiddenFromMe = [{ entity_id: PRIV, kind: 'person' }];
  db.rpc.private_entity_ids = ({ p_viewer }) => (p_viewer === ME ? hiddenFromMe : []);
  db.rpc.memory_for_entity = memoryForEntity(db);
  db.tables = {
    workspaces: [{ id: WS, team_id: TEAM, open_account_visibility: null }],
    teams: [{ id: TEAM }],
    users: [ME, MATE].map((id) => ({ id, supabase_user_id: id, email: `${id}@example.com`, team_id: TEAM, team: { id: TEAM } })),
    workspace_members: [{ workspace_id: WS, user_id: ME, role: 'member' }, { workspace_id: WS, user_id: MATE, role: 'admin' }],
    entities: [
      { id: HARBOR, workspace_id: WS, type: 'company', status: 'active' },
      { id: FERN, workspace_id: WS, type: 'company', status: 'active' },
      { id: THEA, workspace_id: WS, type: 'person', status: 'active' },
      { id: THEO, workspace_id: WS, type: 'person', status: 'active' },
      { id: PRIV, workspace_id: WS, type: 'person', status: 'active' },
    ],
    companies: [{ id: HARBOR, workspace_id: WS, name: 'Harborline', location: 'Leeds, UK' }, { id: FERN, workspace_id: WS, name: 'Fernpoint' }],
    contacts: [
      { id: THEA, workspace_id: WS, first_name: 'Thea', last_name: 'Rask', job_title: 'CRO', company: 'Harborline', company_id: HARBOR },
      { id: THEO, workspace_id: WS, first_name: 'Theo', last_name: 'Ross', job_title: 'Analyst', company: 'Harborline', company_id: HARBOR },
      { id: PRIV, workspace_id: WS, first_name: 'Tia', last_name: 'Pell', company: 'Fernpoint', company_id: FERN },
    ],
    claims: [],
    relationships: [
      { id: 'r1', workspace_id: WS, from_entity_id: THEA, to_entity_id: HARBOR, type: 'works_at', valid_to: null },
      { id: 'r2', workspace_id: WS, from_entity_id: THEO, to_entity_id: HARBOR, type: 'works_at', valid_to: null },
    ],
    entity_aliases: [],
    memory_mentions: [
      // A Probably link on a Harborline call.
      mention(M(1), { resolved_entity_id: THEA, tier: 'probably', method: 'judge', confidence: 0.7 }),
      mention(M(2), { spoken_name: 'Harborline', mention_kind: 'company', resolved_entity_id: HARBOR, tier: 'linked', method: 'judge', quote: 'On Harborline' }),
      // An open one on another call, a joke, and the teammate's own.
      mention(M(3), { source_id: 'source://wispr/s2', said_at: '2026-11-02T10:00:00Z', quote: 'Tia said yes' }),
      mention(M(4), { source_id: 'source://wispr/s2', standing: 'joke', said_at: '2026-11-02T11:00:00Z', quote: "Tia, ha, as if" }),
      mention(M(5), { owner_user_id: MATE, source_id: 'source://wispr/s3', quote: 'their Tia' }),
    ],
  };
});

const as = async (user) => {
  const jwt = await new SignJWT({ role: 'authenticated', email: `${user}@example.com` })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(user).setAudience('authenticated').setExpirationTime('5m')
    .sign(new TextEncoder().encode(process.env.SUPABASE_JWT_SECRET));
  return { authorization: `Bearer ${jwt}` };
};
const post = async (id, body, user = ME) => {
  const r = await fetch(`${base}/api/memory/${id}/confirm`, { method: 'POST', headers: { ...(await as(user)), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const get = async (path, user = ME) => {
  const r = await fetch(base + path, { headers: await as(user) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const row = (id) => db.tables.memory_mentions.find(m => m.id === id);
const unchanged = (id) => {
  const r = row(id);
  return [r.resolved_entity_id, r.tier, r.method];
};

test('Yes links the mention and stores an alias scoped to the account', async () => {
  const r = await post(M(1), { entityId: THEA });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.tier, r.body.resolved_entity_id, r.body.alias], ['linked', THEA, { spoken: 'Tia', scope_entity_id: HARBOR }]);
  assert.deepEqual(unchanged(M(1)), [THEA, 'linked', 'confirmed']);
  const [a] = db.tables.entity_aliases;
  assert.equal(db.tables.entity_aliases.length, 1);
  assert.deepEqual([a.entity_id, a.entity_kind, a.spoken, a.scope_entity_id, a.source, a.created_by], [THEA, 'person', 'Tia', HARBOR, 'confirmed', ME]);
});

test('after Yes, the same spoken name on a Harborline call links with no judge; off Harborline it does not', async () => {
  assert.equal((await post(M(1), { entityId: THEA })).status, 200);
  const sb = getSupabaseClient();
  const source = 'Avery: Tia wants the renewal draft before the board.';
  const tia = { name: 'Tia', kind: 'person', quote: 'Tia wants the renewal draft', why: 'Owns the renewal', share: 'main', speaker: 'Avery', standing: 'first_hand' };
  let judged = 0;
  const judge = async () => { judged++; return null; };
  const run = async (scope) => {
    const pool = await loadResolutionPool(sb, WS, { names: [{ name: 'Tia', kind: 'person' }], scopeEntityIds: scope, ownerUserId: ME });
    return (await resolveMentions({ ...pool, scopeEntityIds: scope, mentions: [tia], source, ownNames: ['Lumen'], peopleOnCall: 2, judge })).mentions[0];
  };
  const on = await run([HARBOR]);
  assert.deepEqual([on.tier, on.entityId, on.method, judged], ['linked', THEA, 'alias', 0]);
  const off = await run([FERN]);
  assert.notEqual(off.method, 'alias');
  assert.notEqual(off.tier, 'linked');
  assert.equal(judged, 1, 'off the account the name goes back to the judge');
});

test('Not them unlinks, remembers the record turned down, and writes no alias', async () => {
  const r = await post(M(1), { entityId: null, verdict: 'not_this' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual([r.body.tier, r.body.resolved_entity_id, r.body.rejected_entity_id], ['unresolved', null, THEA]);
  assert.deepEqual(unchanged(M(1)), [null, 'unresolved', 'rejected']);
  assert.deepEqual(row(M(1)).rejected_entity_ids, [THEA]);
  assert.equal(db.tables.entity_aliases.length, 0);
  // It is open again (Unresolved, so the workspace's Review, Probably rows only, leaves it to a
  // group), and no review offers it the record turned down.
  const review = await get(`/api/memory/review?workspaceId=${WS}`);
  assert.ok(!review.body.rows.some(x => x.id === M(1)));
  assert.equal(row(M(1)).tier, 'unresolved');
  const onThea = await get(`/api/memory/review?entityId=${THEA}`);
  assert.ok(!onThea.body.rows.some(x => x.id === M(1)));
  // Nothing to turn down on an unlinked mention.
  assert.equal((await post(M(1), { entityId: null, verdict: 'not_this' })).status, 409);
});

test('another member cannot confirm or reject my mention, not even an admin', async () => {
  assert.equal((await post(M(1), { entityId: THEA }, MATE)).status, 404);
  assert.equal((await post(M(1), { entityId: null, verdict: 'not_this' }, MATE)).status, 404);
  assert.deepEqual(unchanged(M(1)), [THEA, 'probably', 'judge']);
  assert.equal(db.tables.entity_aliases.length, 0);
});

test('a mention cannot be confirmed onto someone else\'s personal record', async () => {
  const r = await post(M(3), { entityId: PRIV });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'record_not_found');
  assert.deepEqual(unchanged(M(3)), [null, 'unresolved', 'none']);
  assert.equal(db.tables.entity_aliases.length, 0);
});

test('a person mention cannot be confirmed onto a company', async () => {
  const r = await post(M(3), { entityId: HARBOR });
  assert.deepEqual([r.status, r.body.error], [422, 'kind_mismatch']);
  assert.deepEqual(unchanged(M(3)), [null, 'unresolved', 'none']);
  assert.equal(db.tables.entity_aliases.length, 0);
});

test('a joke or a hypothetical cannot be confirmed', async () => {
  let r = await post(M(4), { entityId: THEA });
  assert.deepEqual([r.status, r.body.error], [422, 'not_linkable']);
  row(M(4)).standing = 'hypothetical';
  r = await post(M(4), { entityId: THEA });
  assert.deepEqual([r.status, r.body.error], [422, 'not_linkable']);
  assert.deepEqual(unchanged(M(4)), [null, 'unresolved', 'none']);
  assert.equal(db.tables.entity_aliases.length, 0);
});

test('a malformed request is refused', async () => {
  assert.equal((await post(M(1), {})).status, 400);
  assert.equal((await post(M(1), { entityId: null })).status, 400);
  assert.equal((await post(M(1), { entityId: 'nope' })).status, 400);
  assert.equal((await post('not-a-uuid', { entityId: THEA })).status, 400);
  assert.equal((await post(M(9), { entityId: THEA })).status, 404);
});

test('review: my own Probably mentions, newest first, the current pick first, no joke', async () => {
  const r = await get(`/api/memory/review?workspaceId=${WS}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  // M(3) is Unresolved: a decision only inside a group, never a row of its own (GET-1152).
  assert.deepEqual(r.body.rows.map(x => x.id), [M(1)]);
  const m1 = r.body.rows[0];
  assert.equal(m1.tier, 'probably');
  const { id, kind, name, profile } = m1.candidates[0];
  assert.deepEqual({ id, kind, name, profile }, { id: THEA, kind: 'person', name: 'Thea Rask', profile: 'CRO · Harborline' });
  assert.ok(m1.candidates.length <= 3);
  assert.deepEqual([m1.quote, m1.why, m1.source.title], ['Tia wants the renewal draft', 'Owns the renewal', 'Renewal sync']);
  // The teammate sees only theirs.
  row(M(5)).tier = 'probably'; row(M(5)).resolved_entity_id = THEA; row(M(5)).method = 'judge';
  assert.deepEqual((await get(`/api/memory/review?workspaceId=${WS}`, MATE)).body.rows.map(x => x.id), [M(5)]);
});

test('review never offers someone else\'s personal record; shared, the same review does', async () => {
  const ids = (body) => body.rows.flatMap(x => x.candidates.map(c => c.id));
  const hidden = await get(`/api/memory/review?workspaceId=${WS}`);
  assert.ok(!ids(hidden.body).includes(PRIV));
  assert.ok(!JSON.stringify(hidden.body).includes('Pell'));
  // Proof the check can fail: once it is not personal, "Tia Pell" is the first match for "Tia".
  forgetPrivateIds();
  hiddenFromMe = [];
  const shown = await get(`/api/memory/review?workspaceId=${WS}`);
  assert.ok(ids(shown.body).includes(PRIV));
});

test('review on a record: the rows that offer it and are not already on it', async () => {
  const r = await get(`/api/memory/review?entityId=${THEA}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(r.body.rows.map(x => x.id), [M(3)]);
  assert.equal((await get(`/api/memory/review?entityId=${PRIV}`)).status, 404);
  assert.equal((await get('/api/memory/review')).status, 400);
  // Someone outside the workspace: refused (the auth middleware answers 403 before the route's 404).
  assert.ok([403, 404].includes((await get(`/api/memory/review?workspaceId=${WS}`, '77777777-7777-4777-8777-777777777777')).status));
});
