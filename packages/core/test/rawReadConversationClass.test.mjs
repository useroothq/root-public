// A call's words follow its class (GET-1435). The Message content setting "Everyone with account
// access" opens the words of a BUSINESS call on a company record to the workspace. A partner,
// internal, personal or unknown call stays with the people who were on it and its owner, unless the
// owner shared it (Share memory) or the workspace counts partner calls as business. Every reader goes
// through canReadMeetingRaw (directly, or via canReadDerived), so the rule is pinned there and on
// the derived readers (fact quotes, quotes by ref) that load the call's class themselves.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/rawReadConversationClass.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as privacy from '../dist/privacy/messagePrivacy.mjs';
import { cardClass, hiddenFromViewer } from '../dist/index.js';
const { canReadMeetingRaw, canReadDerived, loadDerivedSources, filterDerivedForViewer, readableSourceRefs } = privacy;
import { fakeDb } from './visibilityFakeDb.mjs';
import { getEvidenceDetail } from '../dist/evidenceDetail.js';

const WS = 'ws';
const COMPANY = 'ent-fernpoint';
const AVERY = 'u-avery';
const theo = (extra = {}) => ({ userId: 'u-theo', emails: new Set(['theo@harborline.example']), contentOpen: { personal: new Set(), ...extra } });
const closedTheo = { userId: 'u-theo', emails: new Set(['theo@harborline.example']) };
const call = (meta = {}, card) => ({ owner_user_id: AVERY, host_email: 'avery@harborline.example', attendee_emails: ['dom@partner.example'], ...meta, ...(card ? { card } : {}) });

test('account setting: a business call on a company record opens to a teammate', () => {
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'business' }), theo(), { entityId: COMPANY }), true);
  assert.equal(canReadMeetingRaw(call({}, { call_type: 'sale' }), theo(), { entityId: COMPANY }), true, 'unstamped, the card says sale');
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'business' }), closedTheo, { entityId: COMPANY }), false, 'participants only: closed');
});

test('account setting: a partner, internal, personal or unknown call stays with the people on it', () => {
  for (const meta of [{ conversation_class: 'partner' }, { conversation_class: 'private' }, {}]) {
    assert.equal(canReadMeetingRaw(call(meta), theo(), { entityId: COMPANY }), false, JSON.stringify(meta));
  }
  for (const card of [{ call_type: 'partner_planning' }, { call_type: 'internal' }, { call_type: 'personal' }, { call_type: null, relationship: null }]) {
    assert.equal(canReadMeetingRaw(call({}, card), theo(), { entityId: COMPANY }), false, JSON.stringify(card));
  }
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'business' }, { call_type: 'sale', memory_visibility: 'private' }), theo(), { entityId: COMPANY }), false, 'Keep private wins');
});

test('the owner and the people on a partner call keep its words', () => {
  const meta = call({ conversation_class: 'partner' });
  assert.equal(canReadMeetingRaw(meta, { userId: AVERY, emails: new Set() }, { entityId: COMPANY }), true);
  assert.equal(canReadMeetingRaw(meta, { userId: 'u-dom', emails: new Set(['dom@partner.example']) }, { entityId: COMPANY }), true);
});

test('partner counts as business when the workspace says so; Share memory opens it', () => {
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'partner' }), theo({ partnerIsBusiness: true }), { entityId: COMPANY }), true);
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'partner' }, { memory_visibility: 'shared' }), theo(), { entityId: COMPANY }), true);
  assert.equal(canReadMeetingRaw(call({ conversation_class: 'partner', visibility: 'personal' }, { memory_visibility: 'shared' }), theo(), { entityId: COMPANY }), false, 'a personal call never opens');
});

test('one class helper: hiddenFromViewer and canReadMeetingRaw agree', () => {
  const cards = [{ call_type: 'sale' }, { call_type: 'partner_planning' }, { call_type: 'internal' }, { call_type: null }, { call_type: 'customer', memory_visibility: 'private' }, { call_type: 'internal', memory_visibility: 'shared' }];
  for (const card of cards) {
    const hidden = hiddenFromViewer({ ...card, owner_user_id: AVERY }, { owner_user_id: AVERY }, theo());
    const words = canReadMeetingRaw({ owner_user_id: AVERY, card }, theo(), { entityId: COMPANY });
    assert.equal(words, !hidden, `${JSON.stringify(card)} (${cardClass(card)})`);
  }
});

// The derived readers load the call's class from its notes and its card.
const world = () => fakeDb({
  claims: [
    { workspace_id: WS, entity_id: COMPANY, property: 'note.dom', invalid_at: null,
      value: { metadata: { source_ref: 'source://wispr/dom', doc_type: 'transcript', owner_user_id: AVERY } } },
    { workspace_id: WS, entity_id: COMPANY, property: 'note.sale', invalid_at: null,
      value: { metadata: { source_ref: 'source://wispr/sale', doc_type: 'transcript', owner_user_id: AVERY } } },
  ],
  conversations: [
    { workspace_id: WS, ref: 'source://wispr/dom', call_type: 'partner_planning', relationship: null, memory_visibility: 'auto' },
    { workspace_id: WS, ref: 'source://wispr/sale', call_type: 'sale', relationship: 'prospect', memory_visibility: 'auto' },
  ],
});
const fact = (ref, quote) => ({ entity_id: COMPANY, property: 'note.fact', value: { metadata: { source_ref: ref, owner_user_id: AVERY, quote } } });

test('the class reaches the derived readers from the conversation card', async () => {
  const db = world();
  const cards = await privacy.loadConversationCards(db, WS, ['source://wispr/dom', 'source://wispr/sale']);
  assert.equal(cards.get('source://wispr/dom').call_type, 'partner_planning');
  const rows = [fact('source://wispr/dom', 'the partner budget split'), fact('source://wispr/sale', 'we need it by March')];
  const src = await loadDerivedSources(db, WS, rows);
  assert.equal(canReadDerived(rows[0], src, theo()), false, 'partner call: closed to a teammate');
  assert.equal(canReadDerived(rows[1], src, theo()), true, 'business call: open on the account setting');
  assert.equal(canReadDerived(rows[0], src, { userId: AVERY, emails: new Set() }), true, 'the owner reads it');
});

test('fact quotes and quotes by ref: no words from a partner call for a teammate', async () => {
  const db = world();
  const [dom, sale] = await filterDerivedForViewer(db, WS, [fact('source://wispr/dom', 'the partner budget split'), fact('source://wispr/sale', 'we need it by March')], theo());
  assert.equal(dom.value.metadata.quote, null);
  assert.equal(sale.value.metadata.quote, 'we need it by March');
  const readable = await readableSourceRefs(db, WS, ['source://wispr/dom', 'source://wispr/sale'], theo(), { entityOf: () => COMPANY });
  assert.deepEqual([...readable].sort(), ['source://wispr/sale']);
});

test('a citation never shows the lines around a quote from a call the reader may not open', async () => {
  const transcript = 'Dom: we split the partner budget forty sixty with the agency\nAvery: fine by me';
  const db = (setting) => fakeDb({
    workspaces: [{ id: setting, message_content_visibility: 'account', partner_calls_business: false }],
    claims: [{ workspace_id: setting, entity_id: COMPANY, property: 'note.dom', invalid_at: null,
      value: { content: transcript, metadata: { source_ref: 'source://wispr/3c9e1a7d-5b2f-4e8a-9c41', doc_type: 'transcript', owner_user_id: AVERY, conversation_class: 'partner', title: 'Avery X Dom' } } }],
    conversations: [{ workspace_id: setting, ref: 'source://wispr/3c9e1a7d-5b2f-4e8a-9c41', call_type: 'partner_planning', memory_visibility: 'auto' }],
  }, { rpc: { private_entity_ids: () => [], crm_personal_contact_ids: () => [] } });
  const quote = 'we split the partner budget forty sixty';
  const theoCtx = (ws) => ({ workspaceId: ws, viewerUserId: 'u-theo', viewerScope: 'member' });
  const other = await getEvidenceDetail(db('ws-ev-1'), 'ws-ev-1', 'source://wispr/3c9e1a7d-5b2f-4e8a-9c41', { quote, ctx: theoCtx('ws-ev-1') });
  assert.equal(other.kind, 'meeting');
  assert.equal(other.context, null, 'no transcript lines for a teammate');
  const owner = await getEvidenceDetail(db('ws-ev-2'), 'ws-ev-2', 'source://wispr/3c9e1a7d-5b2f-4e8a-9c41', { quote, ctx: { ...theoCtx('ws-ev-2'), viewerUserId: AVERY } });
  assert.ok(owner.context, 'the owner gets the lines around the quote');
});
