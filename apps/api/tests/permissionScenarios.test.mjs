// Who sees what when sources sync into a closed workspace (GET-1769). One team: the CEO (an admin) and
// two reps, Mina and Rex. Three scenarios, run through the real rules end to end:
//
//   1. HubSpot: the CRM owner gets the account, its people and its deals. Nobody else on the team does.
//   2. A personal note-taker or mailbox (Granola, Fathom, Fireflies, Wispr, Gmail): the call puts the
//      buyer in the rep's book. Facts from a business call are the team's. The words stay with the
//      people who were on it, the CEO included.
//   3. A company call tool (Fellow, RingCentral): one connection for the team, and each call lands
//      with its host and attendees.
//
// Three layers, as in privacy/memoryVisibility.mjs: the record (held to the book on a closed
// workspace), memory (shared when it came from a business conversation) and raw (the people on it).
// These tests pin today's rules; they change none.
//
// Run: cd apps/api && node --test --test-force-exit tests/permissionScenarios.test.mjs

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import {
  adoptCrmOwnership, attributeRelationship, resolveCallHost,
  canReadMeetingRaw, canReadMessage, loadMessageViewer, forgetMessageViewers, forgetPrivateIds,
} from '@useroothq/core';
import { conversationClass, memoryVisibilityOf, quoteForReader } from '../../../packages/core/dist/privacy/memoryVisibility.mjs';
import { requestBook, openableIds } from '../src/lib/visibility.mjs';
import { sourceScope, canSeeConnection, canManageConnection } from '../src/providers/sourceScope.mjs';
import { wholeWorkspacePath } from '../src/lib/routeAccess.mjs';
import { memDb } from './memDb.mjs';
import { sessionReq } from './closedBook.fixture.mjs';

const WS = '33333333-3333-4333-8333-333333333333';
const CEO = 'u-ceo', MINA = 'u-mina', REX = 'u-rex';
const EMAIL = { [CEO]: 'ceo@lumen.example', [MINA]: 'mina@lumen.example', [REX]: 'rex@lumen.example' };

// Harborline: Mina's buyer, Iris, met on Mina's own Granola. Fernpoint: Rex owns it in HubSpot.
const H = { company: 'c0000000-0000-4000-8000-0000000000a1', person: 'p0000000-0000-4000-8000-0000000000a1', deal: 'd0000000-0000-4000-8000-0000000000a1' };
const F = { company: 'c0000000-0000-4000-8000-0000000000b1', person: 'p0000000-0000-4000-8000-0000000000b1', deal: 'd0000000-0000-4000-8000-0000000000b1' };
const IRIS = 'iris@harborline.example', OTTO = 'otto@fernpoint.example';

/** attribute_relationship as the SQL function does it: add or bump the member, newest touch is primary. */
function attributeInMemory(db, { p_workspace, p_entity, p_user, p_at, p_label }) {
  const claims = db.tables.claims ??= [];
  let row = claims.find(c => c.workspace_id === p_workspace && c.entity_id === p_entity && c.property === 'relationship_owner' && !c.invalid_at);
  if (!row) claims.push(row = { workspace_id: p_workspace, entity_id: p_entity, property: 'relationship_owner', value: { primary: p_user, members: [] } });
  const members = row.value.members;
  const mine = members.find(m => m.user_id === p_user);
  if (mine) { mine.touches += 1; if (p_at > mine.last_touch) mine.last_touch = p_at; if (p_label) mine.label = p_label; }
  else members.push({ user_id: p_user, label: p_label ?? null, last_touch: p_at, touches: 1 });
  row.value.primary = [...members].sort((a, b) => (a.last_touch < b.last_touch ? 1 : -1))[0].user_id;
}

function world({ shareMeetings = [] } = {}) {
  const db = memDb({
    workspaces: [{ id: WS, open_account_visibility: false }],
    users: Object.entries(EMAIL).map(([id, email]) => ({ id, email })),
    workspace_members: [
      { workspace_id: WS, user_id: CEO, role: 'admin', users: { email: EMAIL[CEO], name: 'Cass Ober' } },
      { workspace_id: WS, user_id: MINA, role: 'member', users: { email: EMAIL[MINA], name: 'Mina Sol' }, share_meetings: shareMeetings.includes(MINA) },
      { workspace_id: WS, user_id: REX, role: 'member', users: { email: EMAIL[REX], name: 'Rex Hale' }, share_meetings: shareMeetings.includes(REX) },
    ],
    entities: [
      { id: H.company, workspace_id: WS, type: 'company', name: 'Harborline' },
      { id: H.person, workspace_id: WS, type: 'person', name: 'Iris Vale' },
      { id: H.deal, workspace_id: WS, type: 'deal', name: 'Harborline renewal' },
      { id: F.company, workspace_id: WS, type: 'company', name: 'Fernpoint' },
      { id: F.person, workspace_id: WS, type: 'person', name: 'Otto Lind' },
      { id: F.deal, workspace_id: WS, type: 'deal', name: 'Fernpoint pilot' },
    ],
    relationships: [
      { workspace_id: WS, from_entity_id: H.deal, to_entity_id: H.company, type: 'belongs_to', valid_to: null },
      { workspace_id: WS, from_entity_id: F.deal, to_entity_id: F.company, type: 'belongs_to', valid_to: null },
      { workspace_id: WS, from_entity_id: F.person, to_entity_id: F.company, type: 'works_at', valid_to: null },
      { workspace_id: WS, from_entity_id: H.person, to_entity_id: H.company, type: 'works_at', valid_to: null },
    ],
    contacts: [
      { id: H.person, workspace_id: WS, email: IRIS, company_id: H.company },
      { id: F.person, workspace_id: WS, email: OTTO, company_id: F.company },
    ],
    // What the HubSpot sync writes: the deal owner's address, before anyone matched it to a seat.
    claims: [
      { workspace_id: WS, entity_id: F.deal, property: 'owner_email', value: { value: EMAIL[REX] }, invalid_at: null },
    ],
    observations: [],
  });
  // memDb leaves ilike and rpc out: an exact, case-blind ilike and the one rpc these rules call.
  const from = db.from.bind(db);
  db.from = (table) => { const q = from(table); q.ilike = (k, v) => q.eq(k, String(v).toLowerCase()); return q; };
  db.rpc = async (name, args) => {
    if (name === 'attribute_relationship') attributeInMemory(db, args);
    return { data: [], error: null };
  };
  return db;
}

const req = (userId) => sessionReq(userId, { role: userId === CEO ? 'admin' : 'member' });
const book = (db, userId) => requestBook(db, WS, req(userId));
const sees = async (db, userId, id) => { const b = await book(db, userId); return !b || b.has(id); };
const viewer = (db, userId) => loadMessageViewer(db, WS, userId);

beforeEach(() => { forgetMessageViewers(WS); forgetPrivateIds?.(WS); });

// ── 1. HubSpot ─────────────────────────────────────────────────────────────────────────────────────

test('HubSpot: a company source, so the whole team sees the connection and only an admin changes it', () => {
  assert.equal(sourceScope('hubspot', 'crm'), 'company');
  for (const viewerUserId of [CEO, MINA, REX]) {
    assert.equal(canSeeConnection({ scope: 'company', ownerUserId: CEO, viewerUserId, viewerIsAdmin: viewerUserId === CEO }), true);
  }
  assert.equal(canManageConnection({ scope: 'company', ownerUserId: CEO, viewerUserId: REX, viewerIsAdmin: false }), false);
  assert.equal(canManageConnection({ scope: 'company', ownerUserId: CEO, viewerUserId: CEO, viewerIsAdmin: true }), true);
});

test('HubSpot: before Rex joins, the synced account is nobody\'s, so neither rep sees it; the CEO does', async () => {
  const db = world();
  assert.equal(await sees(db, REX, F.company), false);
  assert.equal(await sees(db, MINA, F.company), false);
  assert.equal(await sees(db, CEO, F.company), true);
  assert.equal(await sees(db, CEO, F.deal), true);
});

test('HubSpot: owner adoption gives Rex the account and its deal, and nothing to Mina', async () => {
  const db = world();
  await adoptCrmOwnership(db, WS, REX);
  const owned = db.tables.claims.find(c => c.entity_id === F.company && c.property === 'relationship_owner');
  assert.deepEqual(owned.value.members.map(m => [m.user_id, m.label]), [[REX, 'crm_owner']]);
  assert.equal(await sees(db, REX, F.company), true);
  assert.equal(await sees(db, REX, F.deal), true);
  assert.equal(await sees(db, MINA, F.company), false);
  assert.equal(await sees(db, MINA, F.deal), false);
  assert.equal(await adoptCrmOwnership(db, WS, MINA).then(r => r.accounts), 0, 'Mina owns nothing in HubSpot');
  assert.equal(await sees(db, MINA, F.company), false);
});

test('HubSpot: the CRM owner also sees the people at the account they own (GET-1770)', async () => {
  const db = world();
  await adoptCrmOwnership(db, WS, REX);
  assert.equal(await sees(db, REX, F.person), true, 'Otto works at Fernpoint, which Rex owns');
  assert.equal(await sees(db, MINA, F.person), false);
  const deal = db.tables.claims.find(c => c.entity_id === F.deal && c.property === 'relationship_owner');
  assert.equal(deal, undefined, 'a deal on an account is not attributed as an account of its own');
});

test('a touch widens up to the company, never down to its other people (GET-1770)', async () => {
  const db = world();
  db.tables.entities.push({ id: 'p0000000-0000-4000-8000-0000000000a2', workspace_id: WS, type: 'person', name: 'Noor Ash' });
  db.tables.relationships.push({ workspace_id: WS, from_entity_id: 'p0000000-0000-4000-8000-0000000000a2', to_entity_id: H.company, type: 'works_at', valid_to: null });
  await attributeRelationship(db, WS, H.person, MINA, { at: '2026-11-20T15:00:00.000Z' });
  assert.equal(await sees(db, MINA, H.company), true);
  assert.equal(await sees(db, MINA, 'p0000000-0000-4000-8000-0000000000a2'), false, 'one email with Iris does not open Noor');
  // Assigned the account by hand: now Mina owns it, and its people come with it.
  db.tables.claims.find(c => c.entity_id === H.company && c.property === 'relationship_owner')
    ?? db.tables.claims.push({ workspace_id: WS, entity_id: H.company, property: 'relationship_owner', value: { primary: MINA, members: [], assigned: MINA } });
  assert.equal(await sees(db, MINA, 'p0000000-0000-4000-8000-0000000000a2'), true, 'an assigned owner sees the people at the account');
  assert.equal(await sees(db, REX, 'p0000000-0000-4000-8000-0000000000a2'), false);
});

test('HubSpot: a logged email is the rep\'s; adoption stamps it and never takes one already owned', async () => {
  const db = world();
  db.tables.observations.push(
    { id: 'o-hs-1', workspace_id: WS, entity_id: F.person, type: 'email_sent', owner_user_id: null, raw: { owner_email: EMAIL[REX], from: EMAIL[REX], to: [OTTO] } },
    { id: 'o-hs-2', workspace_id: WS, entity_id: F.person, type: 'email_sent', owner_user_id: MINA, raw: { owner_email: EMAIL[REX], from: EMAIL[MINA], to: [OTTO] } },
  );
  await adoptCrmOwnership(db, WS, REX);
  const [logged, minas] = db.tables.observations;
  assert.equal(logged.owner_user_id, REX);
  assert.equal(minas.owner_user_id, MINA, 'adoption only fills an empty owner');
  assert.equal(canReadMessage(logged, await viewer(db, REX)), true);
  assert.equal(canReadMessage(logged, await viewer(db, MINA)), false);
  assert.equal(canReadMessage(logged, await viewer(db, CEO)), false, 'no admin bypass on what an email said');
});

test('HubSpot: the raw synced CRM rows are admin only on a closed workspace', () => {
  assert.equal(wholeWorkspacePath({ baseUrl: '/api/data-model', path: '/synced/hubspot/deals/rows', originalUrl: '/api/data-model/synced/hubspot/deals/rows' }), true);
});

// ── 2. Personal note-takers and mailboxes ──────────────────────────────────────────────────────────

test('note-takers and mailboxes are personal: only their owner sees or manages the connection, the CEO included', () => {
  for (const [name, cat] of [['granola', 'meetings'], ['fathom', 'meetings'], ['fireflies', 'meetings'], ['wispr', 'meetings'], ['gmail_oauth', 'email'], ['outlook', 'email']]) {
    assert.equal(sourceScope(name, cat), 'personal', name);
  }
  const conn = { scope: 'personal', ownerUserId: MINA };
  assert.equal(canSeeConnection({ ...conn, viewerUserId: MINA, viewerIsAdmin: false }), true);
  assert.equal(canSeeConnection({ ...conn, viewerUserId: REX, viewerIsAdmin: false }), false);
  assert.equal(canSeeConnection({ ...conn, viewerUserId: CEO, viewerIsAdmin: true }), false);
  assert.equal(canManageConnection({ ...conn, viewerUserId: CEO, viewerIsAdmin: true }), false);
});

/** Mina's Granola call with Iris, filed as the ingest files it: the host, then a touch on the buyer. */
async function minasGranolaCall(db, { at = '2026-11-20T15:00:00.000Z' } = {}) {
  const host = await resolveCallHost(db, WS, { organizerEmail: IRIS, recorderUserId: MINA });
  await attributeRelationship(db, WS, H.person, host, { at });
  return { owner_user_id: host, host_email: EMAIL[MINA], attendee_emails: [EMAIL[MINA], IRIS], conversation_class: 'business' };
}

test('Granola: the recorder owns a call a buyer organised, and the buyer joins the recorder\'s book', async () => {
  const db = world();
  const meta = await minasGranolaCall(db);
  assert.equal(meta.owner_user_id, MINA);
  for (const id of Object.values(H)) assert.equal(await sees(db, MINA, id), true, `Mina sees ${id}`);
  for (const id of Object.values(H)) assert.equal(await sees(db, REX, id), false, `Rex does not see ${id}`);
  assert.equal(await sees(db, CEO, H.person), true);
});

test('Granola: facts from a business call are the team\'s, from a personal or internal call they stay Mina\'s', () => {
  assert.equal(memoryVisibilityOf(conversationClass({ frameType: 'sale' })), 'shared');
  assert.equal(memoryVisibilityOf(conversationClass({ callGroup: 'prospect' })), 'shared');
  assert.equal(memoryVisibilityOf(conversationClass({ frameType: 'personal' })), 'personal');
  assert.equal(memoryVisibilityOf(conversationClass({ frameType: 'internal' })), 'personal');
  assert.equal(memoryVisibilityOf(conversationClass({ frameType: 'sale', personalMailbox: true })), 'personal', 'a personal mailbox keeps everything private');
  assert.equal(memoryVisibilityOf(conversationClass({ frameType: 'sale' }), { shareBusiness: false }), 'personal', 'the workspace can keep all facts with their owners');
});

test('Granola: a shared fact reaches Rex only on a record he can open', async () => {
  const db = world();
  await minasGranolaCall(db);
  assert.deepEqual([...await openableIds(db, WS, req(REX), [H.person])], [], 'not in Rex\'s book: the fact stays out of his reads');
  await attributeRelationship(db, WS, H.person, REX, { at: '2026-11-25T10:00:00.000Z' });
  assert.deepEqual([...await openableIds(db, WS, req(REX), [H.person])], [H.person], 'once Rex is in touch with Iris, her facts are his to read');
});

test('Granola: where Rex reads the fact, he gets one short labelled quote, Mina the words as said', () => {
  const said = 'We need the security review signed off before the end of the quarter because our board meets in January and procurement will not move a contract until legal has seen it.';
  const fact = { quote: said, said_at: '2026-11-20T15:00:00Z', metadata: { owner_user_id: MINA, conversation_class: 'business', speaker: 'Iris Vale', source_ref: 'source://granola/abc' } };
  assert.deepEqual(quoteForReader(fact, { viewerUserId: MINA }), { quote: said });
  const forRex = quoteForReader(fact, { viewerUserId: REX });
  assert.equal(forRex.quote_short, true);
  assert.ok(forRex.quote.split(' ').length <= 25 && forRex.quote.endsWith('…'));
  assert.equal(forRex.quote_label, 'Iris Vale, call, 20 Nov');
  const personal = { ...fact, metadata: { ...fact.metadata, conversation_class: 'private' } };
  assert.deepEqual(quoteForReader(personal, { viewerUserId: REX }), { quote: null }, 'never a quote from a private call');
});

test('Granola: the transcript is Mina\'s and Iris\'s; not Rex\'s even with Iris in his book, not the CEO\'s', async () => {
  const db = world();
  const meta = await minasGranolaCall(db);
  await attributeRelationship(db, WS, H.person, REX, { at: '2026-11-25T10:00:00.000Z' });
  assert.equal(canReadMeetingRaw(meta, await viewer(db, MINA), { entityId: H.person }), true);
  assert.equal(canReadMeetingRaw(meta, await viewer(db, REX), { entityId: H.person }), false);
  assert.equal(canReadMeetingRaw(meta, await viewer(db, CEO), { entityId: H.person }), false, 'no admin bypass');
});

test('Granola: a teammate on the invite reads it, and Share meetings opens only business calls', async () => {
  const onIt = world();
  const meta = await minasGranolaCall(onIt);
  assert.equal(canReadMeetingRaw({ ...meta, attendee_emails: [...meta.attendee_emails, EMAIL[REX]] }, await viewer(onIt, REX)), true);

  const shared = world({ shareMeetings: [MINA] });
  forgetMessageViewers(WS);
  assert.equal(canReadMeetingRaw(meta, await viewer(shared, REX)), true, 'Mina shares her business meetings');
  assert.equal(canReadMeetingRaw({ ...meta, conversation_class: 'private' }, await viewer(shared, REX)), false);
  assert.equal(canReadMeetingRaw({ ...meta, visibility: 'personal' }, await viewer(shared, REX)), false);
});

test('Gmail: an email\'s words are for the people on it; a cc counts, the CEO does not', async () => {
  const db = world();
  const mail = { owner_user_id: MINA, entity_id: H.person, type: 'email_received', raw: { from: IRIS, to: [EMAIL[MINA]], cc: [] } };
  assert.equal(canReadMessage(mail, await viewer(db, MINA)), true);
  assert.equal(canReadMessage(mail, await viewer(db, REX)), false);
  assert.equal(canReadMessage(mail, await viewer(db, CEO)), false);
  assert.equal(canReadMessage({ ...mail, raw: { ...mail.raw, cc: [EMAIL[REX]] } }, await viewer(db, REX)), true);
  assert.equal(canReadMessage({ ...mail, raw: { ...mail.raw, mailbox_owner_ids: [REX] } }, await viewer(db, REX)), true, 'a bcc copy in Rex\'s mailbox');
});

// ── 3. Company call tools ──────────────────────────────────────────────────────────────────────────

test('Fellow and RingCentral are company sources: everyone sees the connection, only an admin changes it', () => {
  assert.equal(sourceScope('fellow', 'meetings'), 'company');
  assert.equal(sourceScope('ringcentral', 'calls'), 'company');
  assert.equal(canSeeConnection({ scope: 'company', ownerUserId: CEO, viewerUserId: MINA, viewerIsAdmin: false }), true);
  assert.equal(canManageConnection({ scope: 'company', ownerUserId: CEO, viewerUserId: MINA, viewerIsAdmin: false }), false);
});

test('Fellow: a call Rex organised is his, whoever connected Fellow, and the buyer joins his book', async () => {
  const db = world();
  const host = await resolveCallHost(db, WS, { organizerEmail: EMAIL[REX], recorderEmail: EMAIL[CEO] });
  assert.equal(host, REX);
  await attributeRelationship(db, WS, F.person, host, { at: '2026-11-21T09:00:00.000Z' });
  assert.equal(await sees(db, REX, F.person), true);
  assert.equal(await sees(db, REX, F.company), true);
  assert.equal(await sees(db, MINA, F.person), false);
});

test('Fellow: a call filed before its host had a seat waits on the host\'s address, and adoption stamps it', async () => {
  const db = world();
  db.tables.observations.push({ id: 'o-fellow-1', workspace_id: WS, entity_id: F.person, type: 'meeting', owner_user_id: null, raw: { host_email: EMAIL[REX] } });
  await adoptCrmOwnership(db, WS, REX);
  assert.equal(db.tables.observations[0].owner_user_id, REX);
});

test('Fellow: the recording is for its host and attendees, not for the admin who connected Fellow', async () => {
  const db = world();
  const meta = { owner_user_id: REX, host_email: EMAIL[REX], attendee_emails: [EMAIL[REX], EMAIL[MINA], OTTO], conversation_class: 'business' };
  assert.equal(canReadMeetingRaw(meta, await viewer(db, REX)), true);
  assert.equal(canReadMeetingRaw(meta, await viewer(db, MINA)), true, 'Mina was on the call');
  assert.equal(canReadMeetingRaw(meta, await viewer(db, CEO)), false);
});

test('RingCentral: a call with no member on it is nobody\'s; its words stay closed to the whole team', async () => {
  const db = world();
  const host = await resolveCallHost(db, WS, { organizerEmail: OTTO, recorderEmail: null });
  assert.equal(host, null, 'never guessed onto a teammate');
  const meta = { owner_user_id: null, host_email: OTTO, attendee_emails: [OTTO], conversation_class: 'business' };
  for (const u of [CEO, MINA, REX]) assert.equal(canReadMeetingRaw(meta, await viewer(db, u)), false, u);
});
