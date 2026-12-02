// Memory belongs to the conversation it came from (Bennet's model, 2026-11-17): the class rule, the quote
// rule, points kept per visibility, topics in two layers, and what a team workflow may read.
// Invented world: Harborline (a buyer), Fernpoint (a partner), Rhea and Theo as members.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/memoryVisibility.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationClass, memoryVisibilityOf, quoteForReader, shortQuote, quoteLabel, isBusinessFact } from '../dist/privacy/memoryVisibility.mjs';
import { shortenDerivedText, filterDerivedForViewer, TEAM_VIEWER } from '../dist/privacy/messagePrivacy.mjs';
import { beliefVisible, topicPage, topicList, pointSources, refreshTopicSummary, factAudience } from '../dist/memory/topics.mjs';
import { workflowReadContext, makeRules } from '../dist/services/workflowReader.mjs';
import { loadBuyerObjections } from '../dist/services/objections.mjs';
import { fakeDb } from './visibilityFakeDb.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const HARBOR = 'aaaaaaaa-0000-4000-8000-000000000001';
const FERN = 'aaaaaaaa-0000-4000-8000-000000000002';
const RHEA = 'u-rhea', THEO = 'u-theo';
const T1 = 'tttttttt-0000-4000-8000-000000000001';

// ── The class rule ──────────────────────────────────────────────────────────────────────────────

test('Memory architecture: partner calls are private, even when the person is relabelled Partner', () => {
  const partner = conversationClass({ frameType: 'partner_planning', peopleGroups: ['partner'] });
  assert.equal(partner, 'partner');
  assert.equal(memoryVisibilityOf(partner), 'personal', 'partner calls count as business is off by default');
  assert.equal(memoryVisibilityOf(conversationClass({ frameType: 'other', callGroup: 'partner', peopleGroups: ['partner'] })), 'personal');
  assert.equal(memoryVisibilityOf(partner, { partnerIsBusiness: true }), 'shared', 'unless the workspace says partner calls are business');
  // The internal call behind the same topic stays private whatever is set.
  assert.equal(memoryVisibilityOf(conversationClass({ frameType: 'internal' }), { partnerIsBusiness: true }), 'personal');
});

test('business: a sale or customer call, or a prospect, customer or CRM person on it', () => {
  assert.equal(conversationClass({ frameType: 'sale' }), 'business');
  assert.equal(conversationClass({ frameType: 'customer' }), 'business');
  assert.equal(conversationClass({ frameType: 'other', peopleGroups: ['prospect'] }), 'business');
  assert.equal(conversationClass({ frameType: 'other', crmPerson: true }), 'business');
  assert.equal(conversationClass({ frameType: 'other', callGroup: 'customer' }), 'business');
  assert.equal(conversationClass({ frameType: 'other' }), 'private');
  assert.equal(conversationClass({ frameType: null }), 'private');
});

test('a friend, network or teammate read forces private; so does a personal mailbox; so does the setting', () => {
  for (const g of ['friend', 'network', 'teammate']) assert.equal(conversationClass({ frameType: 'sale', callGroup: g }), 'private');
  assert.equal(conversationClass({ frameType: 'sale', personalMailbox: true }), 'private');
  assert.equal(conversationClass({ frameType: 'personal', crmPerson: true }), 'private');
  assert.equal(memoryVisibilityOf('business', { shareBusiness: false }), 'personal');
});

// ── The quote rule ──────────────────────────────────────────────────────────────────────────────

const LONG = 'We looked at three tools this quarter and honestly the one thing that keeps coming up is that per seat pricing does not work for a team of our size at all';

test('quotes only from business: one short quote with its label; never from a personal or internal conversation', () => {
  const sale = { quote: LONG, said_at: '2026-11-04T10:00:00Z', metadata: { owner_user_id: THEO, visibility: 'shared', frame_type: 'sale', conversation_class: 'business', speaker: 'Dana Whitlock', engine: 'v2', source_ref: 'source://wispr/abc' } };
  const q = quoteForReader(sale, { viewerUserId: RHEA });
  assert.equal(q.quote.split(' ').length, 25);
  assert.match(q.quote, /…$/);
  assert.equal(q.quote_label, 'Dana Whitlock, call, 4 Nov');
  assert.equal(quoteForReader(sale, { viewerUserId: THEO }).quote, LONG, 'the owner reads their own words');
  const internal = { ...sale, metadata: { ...sale.metadata, frame_type: 'internal', conversation_class: 'private', visibility: 'personal' } };
  assert.equal(quoteForReader(internal, { viewerUserId: RHEA }).quote, null);
  const partner = { ...sale, metadata: { ...sale.metadata, frame_type: 'partner_planning', conversation_class: 'partner', visibility: 'personal' } };
  assert.equal(isBusinessFact(partner.metadata), false);
  assert.equal(shortQuote('Short and sweet'), 'Short and sweet');
  assert.equal(quoteLabel({ metadata: { speaker: 'Mara Okafor', signal_type: 'email_received' }, said_at: '2026-11-03T00:00:00Z' }), 'Mara Okafor, email, 3 Nov');
});

test('a fact from a teammate\'s business email keeps a short quote; a non-business one keeps none (supersedes 2026-10-21)', async () => {
  const row = (id, meta) => ({ id, property: `note.${id}`, entity_id: HARBOR, supporting_observation_ids: [], valid_from: '2026-11-04T10:00:00Z',
    value: { content: `fact ${id}`, metadata: { engine: 'v2', source_ref: `source://wispr/${id}`, owner_user_id: THEO, quote: LONG, ...meta } } });
  const db = fakeDb({ observations: [], claims: [] });
  const [biz, other] = await filterDerivedForViewer(db, WS, [
    row('a', { visibility: 'shared', conversation_class: 'business', frame_type: 'sale' }),
    row('b', { visibility: 'shared', frame_type: 'other' }),
  ], { userId: RHEA, emails: new Set(['rhea@ours.example']) });
  assert.equal(biz.value.metadata.quote.split(' ').length, 25);
  assert.ok(biz.value.metadata.quote_label);
  assert.equal(biz.quote_short, true);
  assert.equal(other.value.metadata.quote, null);
  assert.equal(other.quote_private, true);
  // The team's aggregates read the same way (no longer the system's full call quotes).
  const [team] = await filterDerivedForViewer(db, WS, [row('c', { visibility: 'shared', conversation_class: 'business', frame_type: 'sale' })], TEAM_VIEWER);
  assert.equal(team.value.metadata.quote.split(' ').length, 25);
  assert.equal(shortenDerivedText({ value: { metadata: {} } }).quote_private, true);
});

test('a point carries ONE short quote from someone else\'s sources', () => {
  const f = (id, said_at) => [id, { id, entity_id: HARBOR, content: id, quote: LONG, said_at, source_title: null,
    metadata: { owner_user_id: THEO, visibility: 'shared', conversation_class: 'business', frame_type: 'sale', engine: 'v2' } }];
  const facts = new Map([f('f1', '2026-11-04'), f('f2', '2026-11-03')]);
  const out = pointSources(facts, { visibleFacts: new Set(['f1', 'f2']), viewerUserId: RHEA });
  assert.equal(out.filter(s => s.quote).length, 1);
  assert.equal(pointSources(facts, { visibleFacts: new Set(['f1', 'f2']), viewerUserId: THEO }).filter(s => s.quote).length, 2);
});

// ── Points per visibility class, topics in two layers ─────────────────────────────────────────

const claim = (id, entity_id, metadata) => ({ id, workspace_id: WS, entity_id, property: `note.${id}`, invalid_at: null, value: { content: id, metadata } });
const belief = (id, src, audience, text = id) => ({ id, workspace_id: WS, topic_id: T1, scope_entity_id: null, text, source_claim_ids: src, status: 'current', audience,
  proof_count: src.length, first_said_at: '2026-11-01', last_said_at: '2026-11-02', updated_at: '2026-11-02', tags: [] });

test('a point keeps its sources\' visibility: a shared point shows with only its shared sources; a mixed old one hides', () => {
  const visible = new Set(['f-shared']), current = new Set(['f-shared', 'f-theo']), blocked = new Set();
  assert.equal(beliefVisible({ source_claim_ids: ['f-shared', 'f-theo'], audience: 'shared' }, visible, current, blocked), true);
  assert.equal(beliefVisible({ source_claim_ids: ['f-shared', 'f-theo'], audience: 'mixed' }, visible, current, blocked), false);
  assert.equal(beliefVisible({ source_claim_ids: ['f-shared', 'f-fern'], audience: 'shared' }, visible, new Set([...current, 'f-fern']), new Set(['f-fern'])), false,
    'a fact on a record the reader may not open still hides the point');
  assert.equal(factAudience({ visibility: 'personal', owner_user_id: THEO }), `personal:${THEO}`);
  assert.equal(factAudience({ visibility: 'shared' }), 'shared');
});

function mixedTopic() {
  return fakeDb({
    memory_topics: [{ id: T1, workspace_id: WS, name: 'Pricing', kind: 'shared', grp: 'Sales', summary: { now: 'Per seat is the sticking point.', headline: 'Per seat', changes: [], open: [] }, summary_at: '2026-11-05' }],
    memory_beliefs: [
      belief('b-shared', ['f-sale'], 'shared', 'Harborline says per seat is too much'),
      belief('b-theo', ['f-partner'], `personal:${THEO}`, 'Fernpoint wants a reseller margin'),
    ],
    memory_belief_history: [],
  });
}

test('mixed topic: everyone gets the shared layer and its summary; only Theo gets his private point, marked Only you', async () => {
  const scope = (viewer, visible) => ({ visibleFacts: new Set(visible), currentFacts: new Set(['f-sale', 'f-partner']), blockedFacts: new Set(), hidden: new Set(),
    names: new Map(), viewerUserId: viewer, factOwner: new Map([['f-sale', { owner: THEO, channel: 'call' }], ['f-partner', { owner: THEO, channel: 'call' }]]), memberNames: new Map([[THEO, 'Theo']]) });
  const rhea = await topicPage(mixedTopic(), WS, T1, scope(RHEA, ['f-sale']));
  assert.deepEqual(rhea.points.map(p => p.id), ['b-shared']);
  assert.deepEqual(rhea.only_you, []);
  assert.ok(rhea.summary, 'the summary is built from shared points only, so Rhea reads it');
  assert.equal(rhea.points[0].from_call_of, 'Theo', 'she sees the point, not the call: "from Theo\'s call"');
  const theo = await topicPage(mixedTopic(), WS, T1, scope(THEO, ['f-sale', 'f-partner']));
  assert.deepEqual(theo.points.map(p => p.id), ['b-shared']);
  assert.deepEqual(theo.only_you.map(p => [p.id, p.private]), [['b-theo', true]]);
  assert.equal(theo.points[0].from_call_of, undefined, 'his own call');
  // Counts are per viewer; the topic list says the summary is complete for both.
  const [lr] = await topicList(mixedTopic(), WS, scope(RHEA, ['f-sale']));
  const [lt] = await topicList(mixedTopic(), WS, scope(THEO, ['f-sale', 'f-partner']));
  assert.deepEqual([lr.beliefs, lr.only_you, lr.complete], [1, 0, true]);
  assert.deepEqual([lt.beliefs, lt.only_you, lt.complete], [2, 1, true]);
});

test('a topic with no shared points does not exist for others', async () => {
  const db = fakeDb({ memory_topics: [{ id: T1, workspace_id: WS, name: 'Partner plans', kind: 'shared' }], memory_beliefs: [belief('b-theo', ['f-partner'], `personal:${THEO}`)] });
  const list = await topicList(db, WS, { visibleFacts: new Set(), currentFacts: new Set(['f-partner']), blockedFacts: new Set(), hidden: new Set(), viewerUserId: RHEA });
  assert.equal(list.length, 0);
});

test('the topic summary is written from shared points only', async () => {
  const db = mixedTopic();
  let prompt = '';
  await refreshTopicSummary(db, WS, T1, { ask: async (p) => { prompt = p; return '{"now":"ok","headline":"x","about":"y","changes":[],"open":[]}'; } });
  assert.match(prompt, /Harborline says per seat/);
  assert.doesNotMatch(prompt, /reseller margin/);
});

// ── Workflows ───────────────────────────────────────────────────────────────────────────────────

test('workflow: a personal one reads with its owner\'s access, a shared one as the team', () => {
  assert.deepEqual(workflowReadContext({ visibility: 'personal', user_id: THEO }, WS), { workspaceId: WS, viewerUserId: THEO, viewerScope: 'member', openVisibility: true });
  assert.equal(workflowReadContext({ visibility: 'shared', user_id: THEO }, WS).teamOnly, true);
  assert.equal(workflowReadContext(null, WS).teamOnly, true);
});

test('workflow team page excludes private points: a team run reads no personal fact and no teammate\'s raw', async () => {
  const team = makeRules(workflowReadContext({ visibility: 'shared' }, WS), { hidden: new Set([FERN]), crm: new Set(), viewer: TEAM_VIEWER });
  const own = makeRules(workflowReadContext({ visibility: 'personal', user_id: THEO }, WS), { hidden: new Set(), crm: new Set(), viewer: { userId: THEO, emails: new Set() } });
  const personal = { visibility: 'personal', owner_user_id: THEO };
  assert.equal(team.factOk(HARBOR, personal), false);
  assert.equal(own.factOk(HARBOR, personal), true);
  assert.equal(team.factOk(HARBOR, { visibility: 'shared' }), true);
  assert.equal(team.recordOk(FERN), false, 'a teammate\'s personal record is not in a team report');
  assert.equal(team.rawOk({ property: 'interaction.email_received', owner_user_id: THEO, raw: {} }), false);
  assert.equal(own.rawOk({ property: 'interaction.email_received', owner_user_id: THEO, raw: {} }), true);
  assert.equal(team.rawOk({ property: 'interaction.meeting_held', owner_user_id: THEO }), false);
  // The Objection playbook's material, read as the team.
  const obj = (id, meta) => ({ id, workspace_id: WS, entity_id: HARBOR, property: `note.${id}`, invalid_at: null, computed_at: '2026-11-04', valid_from: '2026-11-04',
    value: { category: 'objection', content: `objection ${id}`, metadata: { voiced_by_contact_id: 'c1', quote: LONG, ...meta } } });
  const db = fakeDb({
    claims: [obj('o-sale', { visibility: 'shared', frame_type: 'sale', conversation_class: 'business', owner_user_id: THEO }), obj('o-partner', { visibility: 'personal', frame_type: 'partner_planning', owner_user_id: THEO })],
    memory_beliefs: [], memory_topics: [], conversations: [], call_relationships: [], contact_relationships: [], claims_is_internal: [],
  });
  const { facts } = await loadBuyerObjections(db, WS, { reader: team, ctx: { conv: new Map(), calls: new Map(), teammates: new Set(), network: new Set() } });
  assert.deepEqual(facts.map(f => f.id), ['o-sale']);
  assert.equal(facts[0].quote.split(' ').length, 25, 'the team page quotes a business call short');
});
