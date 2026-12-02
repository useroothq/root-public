// Visibility leaks closed (audit 2026-11-17, fixes G3, G4, G12, G13, G14, G15). One test per leak.
// Invented world: Harborline (a buyer), Fernpoint (a teammate's personal record), Rhea and Theo as members.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/visibilityLeaks.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { topicList, recordTopics } from '../dist/memory/topics.mjs';
import { hybridSearchClaims } from '../dist/db/hybridSearch.js';
import { canReadMessage } from '../dist/privacy/messagePrivacy.mjs';
import { scorecardReadable } from '../dist/db/callScorecards.js';
import { crmFriendFactVisible, crmPersonalContacts } from '../dist/policy/crmPersonal.js';
import { NO_CONTENT_VIEWER } from '../dist/policy/readContext.js';
import { fakeDb } from './visibilityFakeDb.mjs';

delete process.env.OPENAI_API_KEY;

const WS = '11111111-1111-4111-8111-111111111111';
const HARBOR = 'aaaaaaaa-0000-4000-8000-000000000001';
const FERN = 'aaaaaaaa-0000-4000-8000-000000000002';
const RHEA = 'u-rhea', THEO = 'u-theo';
const T1 = 'tttttttt-0000-4000-8000-000000000001';

const claim = (id, entity_id, content, metadata = {}) => ({
  id, workspace_id: WS, entity_id, property: `note.${id}`, invalid_at: null, valid_from: '2026-11-01T10:00:00Z',
  value: { category: 'pain', content, metadata },
});
const belief = (id, src, text = id) => ({ id, workspace_id: WS, topic_id: T1, scope_entity_id: null, text, source_claim_ids: src, status: 'current',
  proof_count: src.length, first_said_at: '2026-11-01', last_said_at: '2026-11-02', updated_at: '2026-11-02', tags: [] });

test('G3: a topic is marked complete only when the reader sees every point', async () => {
  const db = fakeDb({
    memory_topics: [{ id: T1, workspace_id: WS, name: 'Pricing', kind: 'shared', grp: 'Sales' }],
    memory_beliefs: [belief('b-open', ['f-open']), belief('b-hidden', ['f-hidden'])],
  });
  const all = { visibleFacts: new Set(['f-open', 'f-hidden']), currentFacts: new Set(['f-open', 'f-hidden']), hidden: new Set() };
  const part = { visibleFacts: new Set(['f-open']), currentFacts: new Set(['f-open', 'f-hidden']), hidden: new Set() };
  assert.equal((await topicList(db, WS, all))[0].complete, true);
  const [t] = await topicList(db, WS, part);
  assert.equal(t.beliefs, 1);
  assert.equal(t.complete, false, 'the stored headline was written from a point this reader may not see');
});

test('G4: focus uses the full check on each fact, so a point fed by a teammate\'s private record stays hidden', async () => {
  const db = fakeDb({
    memory_topics: [{ id: T1, workspace_id: WS, name: 'Pricing', kind: 'shared', grp: 'Sales' }],
    memory_beliefs: [belief('b-mixed', ['f-harbor', 'f-fern'], 'Both say per seat is too much')],
    claims: [claim('f-harbor', HARBOR, 'Per seat is too much', { visibility: 'shared' }), claim('f-fern', FERN, 'Per seat is too much here too', { visibility: 'shared' })],
    fact_entities: [], memory_belief_history: [],
  });
  // factVisible alone passes both (both marked shared); the record check fails Fernpoint's.
  const loose = await recordTopics(db, WS, HARBOR, { canSee: () => true });
  assert.equal(loose.length, 1);
  const visibleFacts = new Set(['f-harbor']);
  const strict = await recordTopics(db, WS, HARBOR, { canSee: (_m, f) => visibleFacts.has(f.id) });
  assert.equal(strict.length, 0);
});

test('G12: search finds a teammate\'s shared fact, never their personal one', async () => {
  const facts = [
    claim('f-shared', HARBOR, 'Pricing per seat is too expensive', { owner_user_id: THEO, visibility: 'shared', frame_type: 'sale' }),
    claim('f-personal', HARBOR, 'Pricing of the flat they rent is too expensive', { owner_user_id: THEO, visibility: 'personal', frame_type: 'personal' }),
  ];
  const db = fakeDb({ claims: facts, observations: [] }, {
    rpc: { search_claims_keyword: ({ q }) => q ? facts.map(f => ({ ...f, rank: 1 })) : [], search_names: () => [] },
  });
  const ctx = { workspaceId: WS, viewerUserId: RHEA, viewerScope: 'member', openVisibility: true };
  const r = await hybridSearchClaims(db, WS, 'pricing expensive', { readContext: ctx, semantic: false });
  assert.deepEqual(r.hits.map(h => h.id), ['f-shared']);
  const own = await hybridSearchClaims(db, WS, 'pricing expensive', { readContext: { ...ctx, viewerUserId: THEO }, semantic: false });
  assert.deepEqual(own.hits.map(h => h.id).sort(), ['f-personal', 'f-shared']);
});

test('G14: a message with no owner opens to its participants only', () => {
  const row = { owner_user_id: null, raw: { participants: { from: 'mara@harborline.example', to: ['rhea@ours.example'], cc: [] } } };
  assert.equal(canReadMessage(row, { userId: RHEA, emails: new Set(['rhea@ours.example']) }), true);
  assert.equal(canReadMessage(row, { userId: THEO, emails: new Set(['theo@ours.example']) }), false);
  assert.equal(canReadMessage(row, null), true, 'a system job still reads it');
});

test('G15: a scorecard shows only for a sales call the reader was on', () => {
  const sale = { call_type: 'discovery', rep_user_id: THEO, team_user_ids: [THEO] };
  const member = (id) => ({ workspaceId: WS, viewerUserId: id, viewerScope: 'member' });
  assert.equal(scorecardReadable(sale, member(THEO)), true);
  assert.equal(scorecardReadable(sale, member(RHEA)), false);
  assert.equal(scorecardReadable({ ...sale, team_user_ids: [THEO, RHEA] }, member(RHEA)), true);
  assert.equal(scorecardReadable({ ...sale, call_type: 'internal' }, member(THEO)), false, 'never for a call that is not a sale');
  assert.equal(scorecardReadable(sale, undefined), true, 'the system');
  assert.equal(scorecardReadable(sale, { workspaceId: WS, viewerUserId: NO_CONTENT_VIEWER, viewerScope: 'admin' }), false, 'a workspace key');
});

test('G13: a CRM friend shares CRM fields only; what was heard off a sale stays its owner\'s', async () => {
  const crm = new Set([FERN]);
  const rhea = { workspaceId: WS, viewerUserId: RHEA, viewerScope: 'member' };
  const off = { frame_type: 'partner_planning', owner_user_id: THEO };
  assert.equal(crmFriendFactVisible(FERN, off, rhea, crm), false);
  assert.equal(crmFriendFactVisible(FERN, off, { ...rhea, viewerUserId: THEO }, crm), true);
  assert.equal(crmFriendFactVisible(FERN, { frame_type: 'sale', owner_user_id: THEO }, rhea, crm), true);
  assert.equal(crmFriendFactVisible(HARBOR, off, rhea, crm), true, 'not a CRM friend');
  assert.equal(crmFriendFactVisible(FERN, {}, rhea, crm), true, 'an older fact with no frame');
  // Before PR #220's function exists the list is empty: nothing changes.
  assert.equal((await crmPersonalContacts(fakeDb({}), WS)).size, 0);
});
