// A card for every conversation Root holds, read or not (GET-1746): a sync files emails and calls
// and reads nothing, and `conversations` and `search` read cards, so a filed history must be carded.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/filedCards.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { emailThreadCard, filedCallCard, threadSubject, callTitle, transcriptOf, fileConversationCards, filedSince, threadGrew } from '../dist/services/filedCards.mjs';
import { memDb } from './helpers/memDb.mjs';

const WS = 'ws-1';
const graph = {
  internal: new Set(['me']),
  people: new Map([['me', { name: 'Ada Rep' }], ['mia', { name: 'Mia Lane' }], ['tom', { name: 'Tom Reed' }]]),
  companies: new Set(['harborline']),
  worksAt: new Map([['mia', 'harborline'], ['tom', 'fernpoint']]),
};

test('the subject and title lose what the mail client and the sync put in front of them', () => {
  assert.equal(threadSubject('Re: AW: Fwd: Pricing for Lumen'), 'Pricing for Lumen');
  assert.equal(threadSubject('  '), null);
  assert.equal(callTitle('Meeting notes — Harborline discovery'), 'Harborline discovery');
  assert.equal(callTitle('Weekly sync'), 'Weekly sync');
});

test('an email thread becomes one unread card: newest date, everyone on it, the outside person\'s company', () => {
  const card = emailThreadCard([
    { source: 'gmail', entity_id: 'mia', observed_at: '2026-11-20T10:00:00Z', raw: { thread_id: 't1', subject: 'Pricing for Lumen' } },
    { source: 'gmail', entity_id: 'me', observed_at: '2026-11-22T09:00:00Z', raw: { thread_id: 't1', subject: 'Re: Pricing for Lumen' } },
  ], graph);
  assert.deepEqual(card, {
    ref: 'source://gmail/t1', tool: 'gmail', kind: 'email_thread', title: 'Pricing for Lumen', occurred_at: '2026-11-22T09:00:00Z',
    participants: [{ entity_id: 'me', name: 'Ada Rep', side: 'us' }, { entity_id: 'mia', name: 'Mia Lane', side: 'them' }],
    account_id: 'harborline', owner_user_id: null, read_status: 'unread',
  });
});

test('a filed call becomes one unread card from its notes documents, and its transcript is what gets indexed', () => {
  const docs = [
    { entity_id: 'tom', value: { content: 'short notes', metadata: { source_ref: 'source://fireflies/m1', doc_type: 'meeting_notes', title: 'Meeting notes — Fernpoint demo', date: '2026-11-18T15:00:00Z', owner_user_id: 'u1' } } },
    { entity_id: 'me', value: { content: 'Tom: we need SSO\nAda: we have it', metadata: { source_ref: 'source://fireflies/m1', doc_type: 'transcript', title: 'Meeting notes — Fernpoint demo', date: '2026-11-18T15:00:00Z', owner_user_id: 'u1' } } },
  ];
  const card = filedCallCard('source://fireflies/m1', docs, graph);
  assert.equal(card.kind, 'call');
  assert.equal(card.tool, 'fireflies');
  assert.equal(card.title, 'Fernpoint demo');
  assert.equal(card.account_id, 'fernpoint');
  assert.equal(card.owner_user_id, 'u1');
  assert.equal(card.read_status, 'unread');
  assert.equal(transcriptOf(docs), 'Tom: we need SSO\nAda: we have it');
  assert.equal(filedCallCard('source://fireflies/m2', [], graph), null);
});

function seed() {
  return memDb({
    entities: [
      { id: 'me', workspace_id: WS, type: 'person' },
      { id: 'mia', workspace_id: WS, type: 'person' },
      { id: 'harborline', workspace_id: WS, type: 'company' },
    ],
    relationships: [{ workspace_id: WS, from_entity_id: 'mia', to_entity_id: 'harborline', type: 'works_at', valid_to: null }],
    observations: [
      { id: 'o1', workspace_id: WS, entity_id: 'mia', source: 'gmail', property: 'interaction.email_received', observed_at: '2026-11-20T10:00:00Z', raw: { thread_id: 't1', subject: 'Pricing' } },
      { id: 'o2', workspace_id: WS, entity_id: 'mia', source: 'gmail', property: 'interaction.email_received', observed_at: '2026-11-21T10:00:00Z', raw: { thread_id: 't2', subject: 'Security review' } },
      { id: 'o3', workspace_id: WS, entity_id: 'mia', source: 'fireflies', property: 'interaction.meeting_held', external_id: 'ff_m1_00000000-0000-4000-8000-000000000001', observed_at: '2026-11-18T15:00:00Z' },
      { id: 'o4', workspace_id: WS, entity_id: 'mia', source: 'google_calendar', property: 'interaction.meeting_held', external_id: 'gcal_x', observed_at: '2026-11-18T15:00:00Z' },
    ],
    claims: [
      // Names are claims (entities has no name column).
      { entity_id: 'me', workspace_id: WS, property: 'name', value: 'Ada Rep', invalid_at: null },
      { entity_id: 'mia', workspace_id: WS, property: 'first_name', value: 'Mia', invalid_at: null },
      { entity_id: 'mia', workspace_id: WS, property: 'last_name', value: 'Lane', invalid_at: null },
      { entity_id: 'mia', workspace_id: WS, property: 'note.transcript.1', invalid_at: null, value: { content: 'Mia: what about SSO', metadata: { source_ref: 'source://fireflies/m1', doc_type: 'transcript', title: 'Harborline demo', date: '2026-11-18T15:00:00Z' } } },
    ],
    conversations: [
      // Read already: its summary and tags are the read's, never overwritten by a filed card.
      { workspace_id: WS, ref: 'source://gmail/t2', kind: 'email_thread', tool: 'gmail', title: 'Security review', read_status: 'read', summary: 'They asked for the SOC 2 report.' },
    ],
  });
}

test('what a sync filed is found by workspace: email threads and notetaker calls, never a calendar entry', async () => {
  const found = await filedSince(seed(), { workspaceId: WS });
  assert.deepEqual(found.get(WS), { threads: ['source://gmail/t1', 'source://gmail/t2'], calls: ['source://fireflies/m1'] });
});

test('filing cards: an unread card per new conversation, a read card left alone, a new call indexed once', async () => {
  const db = seed();
  const indexed = [];
  const deps = { internalIds: async () => new Set(['me']), writePassages: async (_s, _w, ref, text) => { indexed.push([ref, text]); return 1; } };
  const out = await fileConversationCards(db, WS, { threads: ['source://gmail/t1', 'source://gmail/t2'], calls: ['source://fireflies/m1'], deps });
  // A read thread is looked at too (it can grow, GET-1813), so both threads count.
  assert.deepEqual(out, { emails: 2, calls: 1, indexed: 1 });
  const byRef = Object.fromEntries(db.tables.conversations.map((c) => [c.ref, c]));
  assert.equal(byRef['source://gmail/t1'].read_status, 'unread');
  assert.equal(byRef['source://gmail/t1'].account_id, 'harborline');
  assert.deepEqual(byRef['source://gmail/t1'].participants, [{ entity_id: 'mia', name: 'Mia Lane', side: 'them' }]);
  assert.equal(byRef['source://gmail/t2'].summary, 'They asked for the SOC 2 report.', 'the read card is untouched');
  assert.equal(byRef['source://fireflies/m1'].title, 'Harborline demo');
  assert.deepEqual(indexed, [['source://fireflies/m1', 'Mia: what about SSO']]);

  // Run again: the cards are refreshed in place, and a call already carded is not indexed twice.
  const again = await fileConversationCards(db, WS, { threads: ['source://gmail/t1'], calls: ['source://fireflies/m1'], deps });
  assert.equal(again.indexed, 0);
  assert.equal(db.tables.conversations.length, 3);
});

test('an unread card already there is refreshed in place; one a read wrote is never set back to unread', async () => {
  const db = seed();
  db.tables.conversations.push({ workspace_id: WS, ref: 'source://gmail/t1', kind: 'email_thread', tool: 'gmail', title: 'Old subject', read_status: 'unread' });
  const deps = { internalIds: async () => new Set(['me']), writePassages: async () => 1 };
  await fileConversationCards(db, WS, { threads: ['source://gmail/t1', 'source://gmail/t2'], deps });
  const byRef = Object.fromEntries(db.tables.conversations.map((c) => [c.ref, c]));
  assert.equal(byRef['source://gmail/t1'].title, 'Pricing');
  assert.equal(byRef['source://gmail/t2'].read_status, 'read');
  assert.equal(byRef['source://gmail/t2'].title, 'Security review');
});


test('a read email thread with a newer message goes back to unread, keeping its summary until it is read again (GET-1813)', async () => {
  const db = seed();
  db.tables.conversations[0].occurred_at = '2026-11-21T10:00:00Z';
  db.tables.observations.push({ id: 'o5', workspace_id: WS, entity_id: 'mia', source: 'gmail', property: 'interaction.email_received', observed_at: '2026-11-25T08:00:00Z', raw: { thread_id: 't2', subject: 'Re: Security review' } });
  await fileConversationCards(db, WS, { threads: ['source://gmail/t2'], deps: { internalIds: async () => new Set(['me']), writePassages: async () => 1 } });
  const t2 = db.tables.conversations.find((c) => c.ref === 'source://gmail/t2');
  assert.equal(t2.read_status, 'unread');
  assert.equal(t2.occurred_at, '2026-11-25T08:00:00Z');
  assert.equal(t2.summary, 'They asked for the SOC 2 report.');
  assert.equal(t2.title, 'Security review', 'only its date and people move');

  // No newer message: a read card stays read.
  t2.read_status = 'read';
  await fileConversationCards(db, WS, { threads: ['source://gmail/t2'], deps: { internalIds: async () => new Set(['me']), writePassages: async () => 1 } });
  assert.equal(t2.read_status, 'read');
});

test('only an email thread grows; a call, an unread card or a card with no date never reopens', () => {
  const card = { kind: 'email_thread', occurred_at: '2026-11-25T08:00:00Z' };
  assert.equal(threadGrew(card, { read_status: 'read', occurred_at: '2026-11-21T10:00:00Z' }), true);
  assert.equal(threadGrew(card, { read_status: 'failed', occurred_at: '2026-11-21T10:00:00Z' }), true);
  assert.equal(threadGrew(card, { read_status: 'read', occurred_at: '2026-11-25T08:00:00Z' }), false);
  assert.equal(threadGrew(card, { read_status: 'unread', occurred_at: '2026-11-21T10:00:00Z' }), false);
  assert.equal(threadGrew(card, { read_status: 'read', occurred_at: null }), false);
  assert.equal(threadGrew({ ...card, kind: 'call' }, { read_status: 'read', occurred_at: '2026-11-21T10:00:00Z' }), false);
});
