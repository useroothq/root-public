// The conversation card (GET-1270): one record per conversation, built from engine v2's read.
// Invented world only (Harborline, Fernpoint).
//
// Run: node --test packages/core/test/conversationCard.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeTag, cardFromRun, facetsOf, topicsOf, mentionsOf, cardSummary, resolveTopic, PROMOTE_AT,
  writeConversationCard, markConversationFailed,
} from '../dist/index.js';

const RUN = {
  ref: 'source://wispr/call-1', title: 'Meeting: Rowan X Avery ', occurredAt: '2026-11-11T17:55:03Z', ownerUserId: 'u-avery',
  output: {
    frame: {
      type: 'prospect_discovery', about: 'Avery walks Rowan through the forecast product and Fernpoint\'s quarter-end process',
      discussed: [{ name: 'Ledgerly', what: 'competitor' }, { name: 'Tamsin', what: 'person' }],
    },
    call: { next_step: { what: 'Rowan sends the board deck before Friday (i12).', when: '2026-11-14', lines: ['L90'], agreed: true } },
    relationship: 'prospect',
    roster: [
      { id: 'u-avery', ref: 'u1', name: 'Avery', side: 'us' },
      { id: 'e-rowan', ref: 'p1', name: 'Rowan Hale', side: 'them', company: 'Fernpoint', company_id: 'e-fernpoint' },
    ],
    items: [
      { id: 'i1', tag: 'Pricing', section: 'pains', signal: { type: 'pain' } },
      { id: 'i2', tag: 'price talk', section: 'objections', signal: { type: 'objection' } },
      { id: 'i3', tag: 'Quarter-end close', section: 'goals', signal: null },
      { id: 'i4', tag: '  quarter end   close ', section: 'goals' },
      { id: 'i5', tag: null, section: 'context' },
    ],
  },
};

test('a tag is lower case, dashed, punctuation-free and short', () => {
  assert.equal(normalizeTag('  Quarter-end  Close! '), 'quarter-end-close');
  assert.equal(normalizeTag('quarter end close'), 'quarter-end-close');
  assert.equal(normalizeTag('15% equity idea'), '15-equity-idea');
  assert.equal(normalizeTag('n8n Railway move'), 'n8n-railway-move');
  assert.equal(normalizeTag(''), null);
  assert.equal(normalizeTag(null), null);
  assert.equal(normalizeTag('x'.repeat(80)).length, 40);
});

test('facets come from the read\'s structure: sections, signals, call type (never the reader\'s competitor guess)', () => {
  assert.deepEqual(facetsOf(RUN.output), [
    'call:prospect-discovery',
    'section:context', 'section:goals', 'section:objections', 'section:pains',
    'signal:objection', 'signal:pain',
  ]);
});

test('topics are the items\' tags, normalised and de-duplicated', () => {
  assert.deepEqual(topicsOf(RUN.output), ['price-talk', 'pricing', 'quarter-end-close']);
});

test('our summary: what the call was about, then the agreed next step, without line or item refs', () => {
  const s = cardSummary(RUN.output);
  assert.equal(s, "Avery walks Rowan through the forecast product and Fernpoint's quarter-end process. Next: Rowan sends the board deck before Friday.");
  assert.equal(cardSummary({ frame: { about: 'A short intro.' } }), 'A short intro.');
  assert.equal(cardSummary({}), null);
});

test('the card: ref, tool, people by side, account, type, route, summary, facets, topics, read', () => {
  const c = cardFromRun(RUN);
  assert.equal(c.ref, 'source://wispr/call-1');
  assert.equal(c.tool, 'wispr');
  assert.equal(c.kind, 'call');
  assert.equal(c.title, 'Meeting: Rowan X Avery');
  assert.deepEqual(c.participants, [
    { entity_id: 'u-avery', name: 'Avery', side: 'us' },
    { entity_id: 'e-rowan', name: 'Rowan Hale', side: 'them' },
  ]);
  assert.equal(c.account_id, 'e-fernpoint');
  assert.equal(c.call_type, 'prospect_discovery');
  assert.equal(c.relationship, 'prospect');
  assert.equal(c.next_step, 'Rowan sends the board deck before Friday.');
  assert.equal(c.read_status, 'read');
  assert.equal(c.owner_user_id, 'u-avery');
  assert.ok(c.topics.includes('pricing'));
});

test('unresolved diarizer ghost speakers (Speaker 3, Speaker 4) are stripped when real speakers are identified', () => {
  const c = cardFromRun({
    ...RUN,
    output: {
      ...RUN.output,
      frame: { type: 'partner_planning', about: 'Avery and Jordan align positioning.' },
      roster: [
        { id: 'u-avery', ref: 'u1', name: 'Avery', side: 'us' },
        { id: 'u-jordan', ref: 'u2', name: 'Jordan', side: 'us' },
        { ref: 's1', name: 'Speaker 3', side: 'unknown', identified: false },
        { ref: 's2', name: 'Speaker 4', side: 'unknown', identified: false },
      ],
    },
  });
  assert.deepEqual(c.participants, [
    { entity_id: 'u-avery', name: 'Avery', side: 'us' },
    { entity_id: 'u-jordan', name: 'Jordan', side: 'us' },
  ]);
});

test('a topic resolves to its tag, through an alias, else stays itself', () => {
  const vocab = [
    { tag: 'pricing', status: 'active', aliases: ['price-talk', 'price'] },
    { tag: 'quarter-end-close', status: 'candidate', aliases: [] },
  ];
  assert.equal(resolveTopic('price-talk', vocab), 'pricing');
  assert.equal(resolveTopic('pricing', vocab), 'pricing');
  assert.equal(resolveTopic('board-deck', vocab), 'board-deck');
});

// ── Writing ────────────────────────────────────────────────────────────────

function fakeDb(seed = {}) {
  const tables = { conversations: [...(seed.conversations ?? [])], conversation_tags: [...(seed.conversation_tags ?? [])] };
  const writes = [];
  const from = (name) => {
    const rows = tables[name];
    const f = [];
    let op = 'select', payload = null, conflict = null;
    const q = {
      select() { return q; },
      eq(c, v) { f.push((r) => r[c] === v); return q; },
      in(c, vs) { f.push((r) => vs.includes(r[c])); return q; },
      maybeSingle() { return q.then((r) => ({ data: r.data?.[0] ?? null, error: null })); },
      upsert(p, o) { op = 'upsert'; payload = Array.isArray(p) ? p : [p]; conflict = (o?.onConflict ?? '').split(','); return q; },
      then(res, rej) {
        if (op === 'upsert') {
          for (const p of payload) {
            const i = rows.findIndex((r) => conflict.every((k) => r[k] === p[k]));
            if (i >= 0) rows[i] = { ...rows[i], ...p }; else rows.push({ ...p });
            writes.push({ table: name, row: p });
          }
          return Promise.resolve({ data: payload, error: null }).then(res, rej);
        }
        return Promise.resolve({ data: rows.filter((r) => f.every((fn) => fn(r))), error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { from, tables, writes };
}

test('writing a card counts each topic once per conversation, and promotes it on the third', async () => {
  const db = fakeDb();
  const base = { ...RUN, output: { ...RUN.output, items: [{ id: 'i1', tag: 'Board deck', section: 'goals' }] } };
  await writeConversationCard(db, 'ws', { ...base, ref: 'source://wispr/a' });
  await writeConversationCard(db, 'ws', { ...base, ref: 'source://wispr/a' });   // a re-read: not a new conversation
  let tag = db.tables.conversation_tags.find((t) => t.tag === 'board-deck');
  assert.equal(tag.conversations, 1);
  assert.equal(tag.status, 'candidate');
  await writeConversationCard(db, 'ws', { ...base, ref: 'source://wispr/b' });
  await writeConversationCard(db, 'ws', { ...base, ref: 'source://wispr/c' });
  tag = db.tables.conversation_tags.find((t) => t.tag === 'board-deck');
  assert.equal(tag.conversations, PROMOTE_AT);
  assert.equal(tag.status, 'active');
  assert.equal(db.tables.conversations.length, 3);
});

test('a topic that is an alias of an existing tag is filed under that tag', async () => {
  const db = fakeDb({ conversation_tags: [{ workspace_id: 'ws', tag: 'pricing', status: 'active', aliases: ['price-talk'], conversations: 4, origin: 'seed' }] });
  await writeConversationCard(db, 'ws', RUN);
  const card = db.tables.conversations[0];
  assert.ok(card.topics.includes('pricing'));
  assert.ok(!card.topics.includes('price-talk'));
  assert.equal(db.tables.conversation_tags.find((t) => t.tag === 'pricing').conversations, 5);
  assert.equal(db.tables.conversation_tags.some((t) => t.tag === 'price-talk'), false);
});

test('a retired tag is never written back onto a card', async () => {
  const db = fakeDb({ conversation_tags: [{ workspace_id: 'ws', tag: 'pricing', status: 'retired', aliases: [], conversations: 2, origin: 'reader' }] });
  await writeConversationCard(db, 'ws', RUN);
  assert.ok(!db.tables.conversations[0].topics.includes('pricing'));
});

test('a failed read leaves a card that says so, keeping what an earlier read wrote', async () => {
  const db = fakeDb();
  await markConversationFailed(db, 'ws', { ref: 'source://wispr/f', title: 'Meeting: Rowan', occurredAt: RUN.occurredAt, ownerUserId: 'u-avery', error: '402 billing_error' });
  let card = db.tables.conversations[0];
  assert.equal(card.read_status, 'failed');
  assert.equal(card.read_error, '402 billing_error');
  assert.equal(card.tool, 'wispr');
  await writeConversationCard(db, 'ws', { ...RUN, ref: 'source://wispr/f' });
  card = db.tables.conversations[0];
  assert.equal(card.read_status, 'read');
  assert.equal(card.read_error, null);
  await markConversationFailed(db, 'ws', { ref: 'source://wispr/f', error: 'timeout' });
  card = db.tables.conversations[0];
  assert.equal(card.read_status, 'failed');
  assert.ok(card.summary, 'a later failed re-read keeps the summary the last good read wrote');
});

test('mentions keep the name as said, with a key; people are not mentions', () => {
  const out = { frame: { discussed: [
    { name: 'GrokBot', what: 'competitor' }, { name: 'grokbot', what: 'tool' }, { name: 'Tamsin', what: 'person' }, { name: 'Ledgerly.io', what: 'company' },
  ] } };
  assert.deepEqual(mentionsOf(out), [
    { name: 'GrokBot', key: 'grokbot', what: 'competitor' },
    { name: 'Ledgerly.io', key: mentionsOf({ frame: { discussed: [{ name: 'Ledgerly.io', what: 'company' }] } })[0].key, what: 'company' },
  ]);
  assert.equal(cardFromRun(RUN).mentions[0].name, 'Ledgerly');
});
