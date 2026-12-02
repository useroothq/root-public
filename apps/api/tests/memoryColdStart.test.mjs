// Memory's cold start on the store (GET-1152): resolvePending reads open mentions, rebuilds the pool
// with what is on file now (claims, leaders, descriptions), asks one judge call per source and writes
// in place; groups are proposed per owner, listed to their owner only, and answered: accept links all
// and learns the names, reject turns the record down for every one. A confirmation re-resolves the
// owner's other mentions of the same name, code only. Invented names, fake judge, fake PostgREST.
//
// Run: cd apps/api && node --test tests/memoryColdStart.test.mjs

import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.SELF_HOSTED = 'true';
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
process.env.AUTH_PROVIDER = 'supabase';
process.env.SUPABASE_JWT_SECRET = 'memory-cold-start-secret-memory-cold-start';
process.env.OPENAI_API_KEY = 'test';

const { db } = await import('./fakeRestTables.mjs');
const { default: express } = await import('express');
const { forgetPrivateIds, getSupabaseClient, resolvePending, groupOpenMentions, DATA_OPEN, DATA_CLOSE } = await import('@useroothq/core');
const { memoryApiRouter } = await import('../src/routes/api/memory.mjs');
const { memoryForEntity, updateMemoryResolution, replaceMemoryReviewGroups } = await import('./memoryFakes.mjs');

const WS = '11111111-1111-4111-8111-111111111111';
const TEAM = '22222222-2222-4222-8222-222222222222';
const FERN = 'a0000000-0000-4000-8000-00000000000f';
const HARBOR = 'a0000000-0000-4000-8000-00000000000a';
const ZZ = 'a0000000-0000-4000-8000-0000000000aa';      // the teammate's personal account, in London too
const THEO = 'd0000000-0000-4000-8000-0000000000e0';    // CEO at Fernway
const THEA = 'd0000000-0000-4000-8000-00000000000d';    // CRO at Harborline
const ME = '55555555-5555-4555-8555-555555555555';
const MATE = '66666666-6666-4666-8666-666666666666';
const M = (n) => `90000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const app = express();
app.use(express.json());
app.use('/api/memory', memoryApiRouter);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
server.keepAliveTimeout = 120_000;
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });

const mention = (id, over) => ({
  id, workspace_id: WS, owner_user_id: ME, source_kind: 'meeting', source_id: 'source://wispr/c1', document_id: null, channel: 'call',
  source_title: 'Co-founder sync', spoken_name: 'the London team', mention_kind: 'company', quote: 'the London team wants the pilot next quarter',
  why: 'Prospect', share: 'main', speaker: 'Avery', speaker_uncertain: false, line_start: 3, line_end: 3, said_at: '2026-10-01T10:00:00Z',
  happened_at: null, standing: 'first_hand', visibility: 'personal', sensitive: false, resolved_entity_id: null, tier: 'unresolved', method: 'none',
  evidence: null, confidence: null, rejected_entity_ids: [], retry_key: null, created_at: '2026-10-01T10:05:00Z', ...over,
});

const dataLines = (prompt) => {
  const lines = prompt.split('\n');
  return lines.slice(lines.indexOf(DATA_OPEN) + 1, lines.indexOf(DATA_CLOSE)).map(l => JSON.parse(l));
};
/** Picks the candidate whose record line holds `name`, citing the first words of the quote. */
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

let hiddenFromMe;
beforeEach(() => {
  forgetPrivateIds();
  hiddenFromMe = [{ entity_id: ZZ, kind: 'account' }];
  db.rpc.private_entity_ids = ({ p_viewer }) => (p_viewer === ME ? hiddenFromMe : []);
  db.rpc.memory_for_entity = memoryForEntity(db);
  db.rpc.update_memory_resolution = updateMemoryResolution(db);
  db.rpc.replace_memory_review_groups = replaceMemoryReviewGroups(db);
  db.tables = {
    workspaces: [{ id: WS, team_id: TEAM, name: 'Lumen', open_account_visibility: null }],
    teams: [{ id: TEAM }],
    users: [ME, MATE].map((id) => ({ id, supabase_user_id: id, email: `${id}@example.com`, team_id: TEAM, team: { id: TEAM } })),
    workspace_members: [{ workspace_id: WS, user_id: ME, role: 'member' }, { workspace_id: WS, user_id: MATE, role: 'admin' }],
    entities: [FERN, HARBOR, ZZ].map(id => ({ id, workspace_id: WS, type: 'company', status: 'active' }))
      .concat([THEO, THEA].map(id => ({ id, workspace_id: WS, type: 'person', status: 'active' }))),
    companies: [
      { id: FERN, workspace_id: WS, name: 'Fernway' },
      { id: HARBOR, workspace_id: WS, name: 'Harborline', location: 'Leeds, UK' },
      { id: ZZ, workspace_id: WS, name: 'Zzsecret Labs', location: 'London, UK' },
    ],
    contacts: [
      { id: THEO, workspace_id: WS, first_name: 'Theo', last_name: 'Lind', job_title: 'CEO', company: 'Fernway', company_id: FERN },
      { id: THEA, workspace_id: WS, first_name: 'Thea', last_name: 'Rask', job_title: 'CRO', company: 'Harborline', company_id: HARBOR },
    ],
    // Call 3, read later in the backfill: "Fernway is based in London, CEO Theo Lind".
    claims: [{ id: 'cl1', workspace_id: WS, entity_id: FERN, property: 'note.1', value: { category: 'general', content: 'Fernway is based in London, CEO Theo Lind' }, invalid_at: null, last_observed_at: '2026-10-03T10:00:00Z' }],
    relationships: [
      { id: 'r1', workspace_id: WS, from_entity_id: THEO, to_entity_id: FERN, type: 'works_at', valid_to: null },
      { id: 'r2', workspace_id: WS, from_entity_id: THEA, to_entity_id: HARBOR, type: 'works_at', valid_to: null },
    ],
    entity_aliases: [],
    memory_review_groups: [],
    memory_mentions: [
      // Call 1: "the London team", before anyone was on file.
      mention(M(1)),
      // Call 2 (Harborline): "Tia", the account linked on the same call.
      mention(M(2), { source_id: 'source://wispr/c2', spoken_name: 'Tia', mention_kind: 'person', quote: 'Tia wants the renewal draft before the board meets', why: 'Owns the renewal', said_at: '2026-10-02T10:00:00Z' }),
      mention(M(3), { source_id: 'source://wispr/c2', spoken_name: 'Harborline', quote: 'On Harborline the renewal is close', resolved_entity_id: HARBOR, tier: 'linked', method: 'judge', said_at: '2026-10-02T10:00:00Z' }),
      // A confirmed row and a rejected one: never touched.
      mention(M(4), { source_id: 'source://wispr/c4', spoken_name: 'the London folks', resolved_entity_id: HARBOR, tier: 'probably', method: 'confirmed', said_at: '2026-10-04T10:00:00Z' }),
      mention(M(5), { source_id: 'source://wispr/c5', spoken_name: 'the London crowd', quote: 'the London crowd sent the deck again', method: 'rejected', rejected_entity_ids: [FERN], said_at: '2026-10-05T10:00:00Z' }),
    ],
  };
});

const supabase = () => getSupabaseClient();
const row = (id) => db.tables.memory_mentions.find(m => m.id === id);
const state = () => JSON.stringify(db.tables.memory_mentions.map(m => [m.id, m.resolved_entity_id, m.tier, m.method, m.retry_key]));

test('after a backfill: call 1\'s "the London team" links to Fernway; "Tia" links to Thea; confirmed and rejected rows stay', async () => {
  const before = JSON.parse(JSON.stringify([row(M(4)), row(M(5))]));
  const judge = (() => {
    const fern = judgePicking('Fernway');
    const thea = judgePicking('Thea Rask');
    const fn = async (p) => (p.includes('Thea Rask') ? thea(p) : fern(p));
    fn.prompts = () => [...fern.prompts, ...thea.prompts];
    return fn;
  })();
  const res = await resolvePending(supabase(), { workspaceId: WS, ownerUserId: ME, judge });
  assert.equal(row(M(1)).resolved_entity_id, FERN);
  assert.ok(['linked', 'probably'].includes(row(M(1)).tier));
  assert.deepEqual([row(M(2)).resolved_entity_id, row(M(2)).tier], [THEA, 'linked']);
  assert.deepEqual([row(M(4)), row(M(5))].map(r => [r.resolved_entity_id, r.tier, r.method]), before.map(r => [r.resolved_entity_id, r.tier, r.method]));
  // One judge call per source with something to ask: c1 and c2. c5's only candidate was turned down.
  assert.equal(res.judgeCalls, 2);
  // The teammate's personal London account never reached a prompt.
  for (const p of judge.prompts()) assert.ok(!p.includes('Zzsecret'), 'a personal record of someone else is never offered');
  // The profile the judge read carried what call 3 put on file.
  assert.ok(judge.prompts().some(p => /Fernway.*CEO Theo Lind.*known: Fernway is based in London/.test(p)));
});

test('idempotent: run twice, the second changes nothing and asks nothing', async () => {
  const judge = judgePicking('Fernway', 0.3);   // never sure: only the keys move
  await resolvePending(supabase(), { workspaceId: WS, ownerUserId: ME, judge });
  const once = state();
  const second = judgePicking('Fernway', 0.3);
  const res = await resolvePending(supabase(), { workspaceId: WS, ownerUserId: ME, judge: second });
  assert.equal(res.judgeCalls, 0);
  assert.equal(second.prompts.length, 0);
  assert.equal(state(), once);
});

test('owner A\'s pass never shows owner B\'s personal records to the judge; B\'s pass may', async () => {
  // The same open mention on each owner's own call.
  db.tables.memory_mentions.push(mention(M(6), { owner_user_id: MATE, source_id: 'source://wispr/b1', source_title: 'Mate call' }));
  const mine = judgePicking('Fernway');
  await resolvePending(supabase(), { workspaceId: WS, ownerUserId: ME, judge: mine });
  assert.ok(mine.prompts.length > 0);
  assert.ok(mine.prompts.every(p => !p.includes('Zzsecret')));
  // Every owner in one run: still one owner at a time, each with their own pool.
  db.tables.memory_mentions.forEach(m => { m.retry_key = null; });
  const all = judgePicking('Fernway');
  await resolvePending(supabase(), { workspaceId: WS, judge: all });
  const title = (p) => dataLines(p)[0].conversation;
  assert.ok(all.prompts.some(p => title(p) === 'Co-founder sync'));
  assert.ok(all.prompts.filter(p => title(p) === 'Co-founder sync').every(p => !p.includes('Zzsecret')));
  // The check can fail: the teammate's own pass offers their own record.
  assert.ok(all.prompts.some(p => title(p) === 'Mate call' && p.includes('Zzsecret')));
});

// ── Groups ───────────────────────────────────────────────────────────────────

const groupRows = () => [
  mention(M(11), { source_id: 'source://wispr/g1', mention_kind: 'person', spoken_name: 'my Icelandic friend', quote: 'my Icelandic friend in London is building an OS for PE firms', why: 'Founder friend, job offer' }),
  mention(M(12), { source_id: 'source://wispr/g2', mention_kind: 'person', spoken_name: 'Aron', quote: 'Aron from London said the PE offer is still open', why: 'Icelandic founder building a PE OS' }),
  mention(M(13), { source_id: 'source://wispr/g3', mention_kind: 'person', spoken_name: 'Aron Knowtham', quote: 'Aron Knowtham asked whether the job offer stands', why: 'Icelandic founder, PE OS, London' }),
];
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
const withTheo = () => {
  db.tables.contacts[0] = { ...db.tables.contacts[0], city: 'London' };
  db.tables.claims.push({ id: 'cl2', workspace_id: WS, entity_id: THEO, property: 'note.2', value: { content: 'Icelandic founder building an operating system for PE firms' }, invalid_at: null, last_observed_at: '2026-10-03T10:00:00Z' });
};

test('three mentions on three calls become one group; accept links all three and learns each name', async () => {
  db.tables.memory_mentions = groupRows();
  withTheo();
  const g = await groupOpenMentions(supabase(), WS, { ownerUserId: ME });
  assert.equal(g.open, 1);
  const list = await get(`/api/memory/review/groups?workspaceId=${WS}`);
  assert.equal(list.status, 200);
  assert.equal(list.body.groups.length, 1);
  const [group] = list.body.groups;
  assert.equal(group.candidate?.id, THEO);
  assert.equal(group.sources, 3);
  assert.ok(group.descriptors.includes('place:london') && group.descriptors.includes('term:pe'));
  assert.ok(group.mentions.every(m => m.quote));
  // Not the teammate's to see or answer.
  assert.deepEqual((await get(`/api/memory/review/groups?workspaceId=${WS}`, MATE)).body.groups, []);
  assert.equal((await post(`/api/memory/review/groups/${group.id}`, { verdict: 'accept' }, MATE)).status, 404);

  const r = await post(`/api/memory/review/groups/${group.id}`, { verdict: 'accept' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.linked, 3);
  for (const id of [M(11), M(12), M(13)]) assert.deepEqual([row(id).resolved_entity_id, row(id).tier, row(id).method], [THEO, 'linked', 'confirmed']);
  const spoken = db.tables.entity_aliases.filter(a => a.entity_id === THEO).map(a => a.spoken).sort();
  assert.deepEqual([...new Set(spoken)], ['Aron', 'Aron Knowtham', 'my Icelandic friend']);
  // Answered: the group is gone from the list and is not proposed again.
  assert.deepEqual((await get(`/api/memory/review/groups?workspaceId=${WS}`)).body.groups, []);
  await groupOpenMentions(supabase(), WS, { ownerUserId: ME });
  assert.equal(db.tables.memory_review_groups.filter(x => x.status === 'open').length, 0);
});

test('reject turns the record down for every mention, and the same proposal never comes back', async () => {
  db.tables.memory_mentions = groupRows();
  withTheo();
  await groupOpenMentions(supabase(), WS, { ownerUserId: ME });
  const [group] = (await get(`/api/memory/review/groups?workspaceId=${WS}`)).body.groups;
  const r = await post(`/api/memory/review/groups/${group.id}`, { verdict: 'reject' });
  assert.equal(r.status, 200);
  for (const id of [M(11), M(12), M(13)]) assert.ok(row(id).rejected_entity_ids.includes(THEO), id);
  await groupOpenMentions(supabase(), WS, { ownerUserId: ME });
  assert.deepEqual((await get(`/api/memory/review/groups?workspaceId=${WS}`)).body.groups, []);
  // Answering a closed group: refused.
  assert.equal((await post(`/api/memory/review/groups/${group.id}`, { verdict: 'accept' })).status, 409);
  assert.equal((await post(`/api/memory/review/groups/${group.id}`, { verdict: 'maybe' })).status, 400);
});

test('a group whose stored record became someone else\'s personal one is no longer a decision', async () => {
  db.tables.memory_mentions = groupRows();
  withTheo();
  await groupOpenMentions(supabase(), WS, { ownerUserId: ME });
  hiddenFromMe = [{ entity_id: THEO, kind: 'person' }];
  forgetPrivateIds();
  const list = await get(`/api/memory/review/groups?workspaceId=${WS}`);
  // Review shows only groups with a record to propose; this one has none the viewer may open.
  assert.deepEqual(list.body.groups, []);
  assert.ok(!JSON.stringify(list.body).includes(THEO));
  const [stored] = db.tables.memory_review_groups.filter(g => g.status === 'open');
  assert.equal((await post(`/api/memory/review/groups/${stored.id}`, { verdict: 'accept', entityId: THEO })).status, 404);
});

test('Review is only real decisions: a Probably mention is one item, answered like a group; not on file never shows', async () => {
  db.tables.memory_mentions = [
    mention(M(31), { source_id: 'source://wispr/p1', mention_kind: 'person', spoken_name: 'Tia', quote: 'Tia wants the draft', resolved_entity_id: THEA, tier: 'probably', method: 'judge', said_at: '2026-10-08T10:00:00Z' }),
    mention(M(32), { source_id: 'source://wispr/p2', mention_kind: 'person', spoken_name: 'my parents', quote: 'my parents are visiting', not_on_file: true, said_at: '2026-10-09T10:00:00Z' }),
    mention(M(33), { source_id: 'source://wispr/p3', mention_kind: 'person', spoken_name: 'Ilse', quote: 'Ilse sent the photos', said_at: '2026-10-09T11:00:00Z' }),
  ];
  const list = await get(`/api/memory/review/groups?workspaceId=${WS}`);
  assert.equal(list.status, 200, JSON.stringify(list.body));
  assert.deepEqual(list.body.groups.map(g => [g.id, g.type, g.candidate?.id, g.mention_count, g.quote, g.sources]), [[M(31), 'mention', THEA, 1, 'Tia wants the draft', 1]]);
  // Not them, through the same answer the drawer sends for a group.
  const no = await post(`/api/memory/review/groups/${M(31)}`, { verdict: 'reject' });
  assert.equal(no.status, 200, JSON.stringify(no.body));
  assert.deepEqual([row(M(31)).tier, row(M(31)).resolved_entity_id, row(M(31)).rejected_entity_ids], ['unresolved', null, [THEA]]);
  assert.deepEqual((await get(`/api/memory/review/groups?workspaceId=${WS}`)).body.groups, []);
  // Yes on another Probably row links it.
  row(M(33)).tier = 'probably'; row(M(33)).resolved_entity_id = THEA; row(M(33)).method = 'judge';
  assert.equal((await post(`/api/memory/review/groups/${M(33)}`, { verdict: 'accept' }, MATE)).status, 404);
  const yes = await post(`/api/memory/review/groups/${M(33)}`, { verdict: 'accept' });
  assert.equal(yes.status, 200, JSON.stringify(yes.body));
  assert.deepEqual([row(M(33)).tier, row(M(33)).method], ['linked', 'confirmed']);
  // Not a Probably row any more: closed.
  assert.equal((await post(`/api/memory/review/groups/${M(33)}`, { verdict: 'accept' })).status, 409);
});

test('the not-on-file mentions are never grouped, and the review count leaves them out', async () => {
  db.tables.memory_mentions = groupRows().map(m => ({ ...m, not_on_file: true }));
  withTheo();
  const g = await groupOpenMentions(supabase(), WS, { ownerUserId: ME });
  assert.equal(g.groups, 0);
  const { countMemoryReview } = await import('@useroothq/core');
  db.tables.memory_mentions.push(mention(M(41), { source_id: 'source://wispr/q1', mention_kind: 'person', spoken_name: 'Tia', resolved_entity_id: THEA, tier: 'probably', method: 'judge' }));
  const c = await countMemoryReview(supabase(), WS, ME);
  assert.deepEqual([c.toReview, c.probably, c.groups, c.notOnFile], [1, 1, 0, 3]);
});

test('a confirmation settles the owner\'s other open mentions of the same name, with no model call', async () => {
  // Another Harborline call with an open "Tia".
  db.tables.memory_mentions.push(
    mention(M(21), { source_id: 'source://wispr/c9', spoken_name: 'Tia', mention_kind: 'person', quote: 'Tia approved the order form today', said_at: '2026-10-09T10:00:00Z' }),
    mention(M(22), { source_id: 'source://wispr/c9', spoken_name: 'Harborline', quote: 'Harborline approved the order form', resolved_entity_id: HARBOR, tier: 'linked', method: 'judge', said_at: '2026-10-09T10:00:00Z' }),
  );
  const r = await post(`/api/memory/${M(2)}/confirm`, { entityId: THEA });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.alias?.scope_entity_id, HARBOR);
  // The scoped alias decides the other Harborline call's "Tia".
  assert.deepEqual([row(M(21)).resolved_entity_id, row(M(21)).tier, row(M(21)).method], [THEA, 'linked', 'alias']);
});
