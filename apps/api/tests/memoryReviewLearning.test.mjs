// Review that learns (GET-1157), through the real routes on the fake PostgREST: one question per name
// (one row for three "Pia"s, one answer for all), a title is never a quote, Yes remembered with its
// context, Not them remembered as a negative alias, and calibration from recorded answers. Invented
// names, fake judge, no model, no database.
//
// Run: cd apps/api && node --test tests/memoryReviewLearning.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.SELF_HOSTED = 'true';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_JWT_SECRET = 'memory-learning-secret-memory-learning-secret';
process.env.OPENAI_API_KEY = 'test';

const { db } = await import('./fakeRestTables.mjs');
const { default: express } = await import('express');
const { forgetPrivateIds, getSupabaseClient, resolvePending, countMemoryReview, DATA_OPEN, DATA_CLOSE } = await import('@useroothq/core');
const { memoryApiRouter } = await import('../src/routes/api/memory.mjs');
const { memoryForEntity, updateMemoryResolution, replaceMemoryReviewGroups } = await import('./memoryFakes.mjs');

const WS = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const FERN = 'a0000000-0000-4000-8000-00000000000f';
const CLAIRE = 'd0000000-0000-4000-8000-0000000000c1';   // Pia Nordeng, COO at Fernway
const ROWAN = 'd0000000-0000-4000-8000-0000000000c2';    // Rowan Pike, on the pilot calls
const ME = '55555555-5555-4555-8555-555555555555';
const MATE = '66666666-6666-4666-8666-666666666666';
const M = (n) => `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const TITLE = 'Pia <> Avery <> Rowan';

const app = express();
app.use(express.json());
app.use('/api/memory', memoryApiRouter);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
server.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });

const mention = (id, over) => ({
  id, workspace_id: WS, owner_user_id: ME, source_kind: 'meeting', source_id: 'source://wispr/c1', document_id: null, channel: 'call',
  source_title: 'Pilot call', spoken_name: 'Pia', mention_kind: 'person', quote: 'Pia said the pilot can start in March',
  why: 'Owns the pilot', share: 'main', speaker: 'Avery', speaker_uncertain: false, line_start: 3, line_end: 3, said_at: '2026-10-01T10:00:00Z',
  happened_at: null, standing: 'first_hand', visibility: 'personal', sensitive: false, resolved_entity_id: null, tier: 'unresolved', method: 'none',
  evidence: null, confidence: null, rejected_entity_ids: [], retry_key: null, match_kind: null, from_title: false, created_at: '2026-10-01T10:05:00Z', ...over,
});
const probably = (id, over) => mention(id, { resolved_entity_id: CLAIRE, tier: 'probably', method: 'judge', match_kind: 'first_name', confidence: 0.8, ...over });

const dataLines = (prompt) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf(DATA_OPEN) + 1, lines.indexOf(DATA_CLOSE)).map(l => JSON.parse(l));
};
const judgePicking = (name, confidence = 0.95) => {
  const prompts = [];
  const fn = async (prompt) => {
    prompts.push(prompt);
    return JSON.stringify({ answers: dataLines(prompt).filter(x => x.mention).map(it => ({
      mention: it.mention, pick: it.candidates.find(c => c.record.includes(name))?.key ?? 'cant_tell',
      evidence: String(it.quote ?? '').split(' ').slice(0, 4).join(' '), confidence,
    })) });
  };
  fn.prompts = prompts;
  return fn;
};

beforeEach(() => {
  forgetPrivateIds();
  db.rpc.private_entity_ids = () => [];
  db.rpc.memory_for_entity = memoryForEntity(db);
  db.rpc.update_memory_resolution = updateMemoryResolution(db);
  db.rpc.replace_memory_review_groups = replaceMemoryReviewGroups(db);
  db.tables = {
    workspaces: [{ id: WS, team_id: TEAM, name: 'Lumen', open_account_visibility: null }],
    teams: [{ id: TEAM }],
    users: [ME, MATE].map((id) => ({ id, supabase_user_id: id, email: `${id}@example.com`, team_id: TEAM, team: { id: TEAM } })),
    workspace_members: [{ workspace_id: WS, user_id: ME, role: 'member' }, { workspace_id: WS, user_id: MATE, role: 'member' }],
    entities: [{ id: FERN, workspace_id: WS, type: 'company', status: 'active' }]
      .concat([CLAIRE, ROWAN].map(id => ({ id, workspace_id: WS, type: 'person', status: 'active' }))),
    companies: [{ id: FERN, workspace_id: WS, name: 'Fernway' }],
    // No works_at on file: a confirmed alias has no account scope, so its context is what holds it.
    contacts: [
      { id: CLAIRE, workspace_id: WS, first_name: 'Pia', last_name: 'Nordeng', job_title: 'COO', company: 'Fernway' },
      { id: ROWAN, workspace_id: WS, first_name: 'Rowan', last_name: 'Pike', job_title: 'CRO' },
    ],
    claims: [],
    relationships: [],
    entity_aliases: [],
    entity_alias_rejections: [],
    memory_review_answers: [],
    memory_review_groups: [],
    memory_mentions: [],
  };
});

const supabase = () => getSupabaseClient();
const row = (id) => db.tables.memory_mentions.find(m => m.id === id);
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
const post = async (path, body, user = ME) => {
  const r = await fetch(base + path, { method: 'POST', headers: { ...(await as(user)), 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const review = async () => (await get(`/api/memory/review/groups?workspaceId=${WS}`)).body.groups;

/** Three calls where "Pia" is probably Pia Nordeng, plus one whose "quote" is the meeting title. */
const threePias = () => [
  probably(M(1), { source_id: 'source://wispr/c1', said_at: '2026-10-01T10:00:00Z', quote: 'Pia said the pilot can start in March' }),
  probably(M(2), { source_id: 'source://wispr/c2', said_at: '2026-10-02T10:00:00Z', quote: 'Pia wants the order form this week' }),
  probably(M(3), { source_id: 'source://wispr/c3', said_at: '2026-10-03T10:00:00Z', quote: 'Pia will bring legal to the next call' }),
  probably(M(4), { source_id: 'source://wispr/c4', said_at: '2026-10-04T10:00:00Z', quote: TITLE, source_title: TITLE }),
];

// ── 1. One question per name ──────────────────────────────────────────────────

test('three Pias are one question; Yes links every one and is recorded once', async () => {
  db.tables.memory_mentions = threePias();
  const items = await review();
  assert.equal(items.length, 1, JSON.stringify(items));
  const [it] = items;
  assert.equal(it.candidate.id, CLAIRE);
  assert.equal(it.mention_count, 4);
  assert.deepEqual([...it.mention_ids].sort(), [M(1), M(2), M(3), M(4)]);
  // The newest said quote, not the title; the title row is marked, never shown as a quote.
  assert.equal(it.quote, 'Pia will bring legal to the next call');
  assert.equal(it.id, M(3));
  const titled = it.mentions.find(m => m.id === M(4));
  assert.deepEqual([titled.quote, titled.from_title], [null, true]);
  assert.equal((await countMemoryReview(supabase(), WS, ME)).toReview, 1);

  const yes = await post(`/api/memory/review/groups/${it.id}`, { verdict: 'accept' });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  assert.equal(yes.body.linked, 4);
  for (const id of [M(1), M(2), M(3), M(4)]) assert.deepEqual([row(id).tier, row(id).resolved_entity_id, row(id).method], ['linked', CLAIRE, 'confirmed']);
  assert.deepEqual(db.tables.memory_review_answers.map(a => [a.match_kind, a.verdict, a.mention_ids.length]), [['first_name', 'yes', 4]]);
  assert.deepEqual(await review(), []);
});

test('Not them on one name settles all its mentions and is remembered', async () => {
  db.tables.memory_mentions = threePias();
  const [it] = await review();
  const no = await post(`/api/memory/review/groups/${it.id}`, { verdict: 'reject' });
  assert.equal(no.status, 200, JSON.stringify(no.body));
  for (const id of [M(1), M(2), M(3), M(4)]) {
    assert.deepEqual([row(id).tier, row(id).resolved_entity_id], ['unresolved', null], id);
    assert.ok(row(id).rejected_entity_ids.includes(CLAIRE), id);
  }
  assert.deepEqual(db.tables.entity_alias_rejections.map(r => [r.entity_id, r.normalized]), [[CLAIRE, 'pia']]);
  assert.deepEqual(db.tables.memory_review_answers.map(a => [a.match_kind, a.verdict]), [['first_name', 'no']]);
  assert.deepEqual(await review(), []);
});

// ── 2. Titles are not quotes ──────────────────────────────────────────────────

test('a name heard only in a title is never a review row', async () => {
  db.tables.memory_mentions = [
    probably(M(4), { source_id: 'source://wispr/c4', quote: TITLE, source_title: TITLE }),
    probably(M(5), { source_id: 'source://wispr/c5', quote: null, from_title: true, source_title: 'Pia / Avery' }),
  ];
  assert.deepEqual(await review(), []);
  assert.equal((await countMemoryReview(supabase(), WS, ME)).toReview, 0);
});

// ── 3. Remembered answers ─────────────────────────────────────────────────────

test('Yes is remembered with who was on the call: Pia with Rowan again links at once; Pia elsewhere still goes to the judge', async () => {
  db.tables.memory_mentions = [
    probably(M(1), { source_id: 'source://wispr/c1' }),
    // Rowan is linked on that call: the context the alias is confirmed alongside.
    mention(M(2), { source_id: 'source://wispr/c1', spoken_name: 'Rowan', quote: 'Rowan asked for the order form', resolved_entity_id: ROWAN, tier: 'linked', method: 'judge' }),
    // Another call with Rowan, and one with nobody known.
    mention(M(3), { source_id: 'source://wispr/c7', said_at: '2026-10-07T10:00:00Z', quote: 'Pia sent the security review' }),
    mention(M(4), { source_id: 'source://wispr/c7', spoken_name: 'Rowan', quote: 'Rowan joined late', resolved_entity_id: ROWAN, tier: 'linked', method: 'judge', said_at: '2026-10-07T10:00:00Z' }),
    mention(M(5), { source_id: 'source://wispr/c8', said_at: '2026-10-08T10:00:00Z', quote: 'Pia from the climbing gym says hi' }),
  ];
  const r = await post(`/api/memory/${M(1)}/confirm`, { entityId: CLAIRE });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const [alias] = db.tables.entity_aliases;
  assert.deepEqual([alias.entity_id, alias.normalized, alias.scope_entity_id, alias.context_entity_ids], [CLAIRE, 'pia', null, [ROWAN]]);
  // Right after the answer, code only: the call with Rowan links; the other is untouched.
  assert.deepEqual([row(M(3)).resolved_entity_id, row(M(3)).tier, row(M(3)).method], [CLAIRE, 'linked', 'alias']);
  assert.deepEqual([row(M(5)).resolved_entity_id, row(M(5)).tier], [null, 'unresolved']);
  // The nightly pass asks the judge about the other one: the alias is only a hint there.
  const judge = judgePicking('Pia Nordeng', 0.6);
  await resolvePending(supabase(), { workspaceId: WS, ownerUserId: ME, judge });
  assert.equal(judge.prompts.length, 1);
  assert.equal(row(M(5)).method, 'judge');
  // A second Yes with other people widens the context instead of adding a row.
  assert.equal(db.tables.entity_aliases.length, 1);
});

test('Not them is remembered for me: the record is never offered for that name again in my memory, until I say Yes; a teammate\'s is untouched', async () => {
  db.tables.memory_mentions = [
    probably(M(1), { source_id: 'source://wispr/c1' }),
    mention(M(2), { source_id: 'source://wispr/c2', said_at: '2026-10-02T10:00:00Z', quote: 'Pia wants the order form this week' }),
    // A teammate's open Probably on the same name and record: their personal memory, not mine to change.
    probably(M(3), { owner_user_id: MATE, source_id: 'source://wispr/m1' }),
    mention(M(4), { owner_user_id: MATE, source_id: 'source://wispr/m2', said_at: '2026-10-03T10:00:00Z', quote: 'Pia booked the onsite for May' }),
  ];
  const no = await post(`/api/memory/${M(1)}/confirm`, { entityId: null, verdict: 'not_this' });
  assert.equal(no.status, 200, JSON.stringify(no.body));
  assert.deepEqual(db.tables.entity_alias_rejections.map(r => [r.entity_id, r.normalized, r.entity_kind, r.user_id]), [[CLAIRE, 'pia', 'person', ME]]);
  assert.deepEqual([row(M(3)).tier, row(M(3)).resolved_entity_id], ['probably', CLAIRE], 'a teammate\'s row is never unlinked by my answer');
  // The teammate's own pass still offers Pia Nordeng for their "Pia".
  const theirs = judgePicking('Pia Nordeng');
  await resolvePending(supabase(), { workspaceId: WS, ownerUserId: MATE, judge: theirs });
  assert.ok(theirs.prompts.some(p => p.includes('Pia Nordeng')));
  assert.equal(row(M(4)).resolved_entity_id, CLAIRE);
  assert.deepEqual(db.tables.memory_review_answers.map(a => [a.match_kind, a.verdict]), [['first_name', 'no']]);
  // The later pass never offers Pia Nordeng for "Pia" again.
  const judge = judgePicking('Pia Nordeng');
  await resolvePending(supabase(), { workspaceId: WS, ownerUserId: ME, judge });
  assert.ok(judge.prompts.every(p => !p.includes('Pia Nordeng')));
  assert.equal(row(M(2)).resolved_entity_id, null);
  // "Pia Nordeng" said in full still finds her.
  db.tables.memory_mentions.push(mention(M(9), { source_id: 'source://wispr/c9', spoken_name: 'Pia Nordeng', quote: 'Pia Nordeng signed the order form' }));
  const full = judgePicking('Pia Nordeng');
  await resolvePending(supabase(), { workspaceId: WS, ownerUserId: ME, judge: full });
  assert.equal(row(M(9)).resolved_entity_id, CLAIRE);
  // A later Yes for the same name lifts the negative alias.
  row(M(2)).tier = 'probably'; row(M(2)).resolved_entity_id = CLAIRE; row(M(2)).method = 'judge';
  assert.equal((await post(`/api/memory/${M(2)}/confirm`, { entityId: CLAIRE })).status, 200);
  assert.deepEqual(db.tables.entity_alias_rejections, []);
});

// ── 4. Calibration ───────────────────────────────────────────────────────────

const answers = (kind, verdict, n) => Array.from({ length: n }, (_, i) => ({
  id: `ans-${kind}-${verdict}-${i}`, workspace_id: WS, owner_user_id: ME, match_kind: kind, verdict, entity_id: null, mention_ids: [], created_at: `2026-09-0${(i % 9) + 1}T10:00:00Z`,
}));

test('five Yes for first names: the pass links the next one on its own, marked auto, and Not them undoes it and counts', async () => {
  db.tables.memory_review_answers = answers('first_name', 'yes', 5);
  db.tables.memory_mentions = [probably(M(1), { source_id: 'source://wispr/c1', retry_key: 'v1:seen' })];
  let asked = 0;
  await resolvePending(supabase(), { workspaceId: WS, ownerUserId: ME, judge: async () => { asked++; return null; } });
  assert.equal(asked, 0);
  assert.deepEqual([row(M(1)).tier, row(M(1)).method, row(M(1)).resolved_entity_id], ['linked', 'history', CLAIRE]);
  const mem = await get(`/api/memory/${CLAIRE}`);
  assert.equal(mem.status, 200);
  assert.deepEqual(mem.body.rows.map(r => [r.id, r.auto]), [[M(1), true]]);
  const no = await post(`/api/memory/${M(1)}/confirm`, { entityId: null, verdict: 'not_this' });
  assert.equal(no.status, 200);
  assert.deepEqual([row(M(1)).tier, row(M(1)).resolved_entity_id], ['unresolved', null]);
  assert.equal(db.tables.memory_review_answers.filter(a => a.verdict === 'no').length, 1);
});

test('five No for sound-alikes: those stop being review rows; other kinds still ask', async () => {
  db.tables.memory_review_answers = answers('sound', 'no', 5);
  db.tables.memory_mentions = [
    probably(M(1), { source_id: 'source://wispr/c1', spoken_name: 'Clare', match_kind: 'sound' }),
    probably(M(2), { source_id: 'source://wispr/c2', said_at: '2026-10-02T10:00:00Z', quote: 'Pia wants the order form this week' }),
  ];
  const items = await review();
  assert.deepEqual(items.map(i => i.id), [M(2)]);
  assert.equal((await countMemoryReview(supabase(), WS, ME)).toReview, 1);
  // Four answers are not enough to decide anything.
  db.tables.memory_review_answers = answers('sound', 'no', 4);
  assert.equal((await review()).length, 2);
});
