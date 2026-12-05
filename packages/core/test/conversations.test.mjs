// What an agent reads of conversations (GET-1271): cards, then one source's words, behind the
// Permissions settings. Invented world: Harborline (us), Fernpoint (them).
//
// Run: node --test packages/core/test/conversations.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listConversations, readConversationSource, passagesAround, cardInBook, ExceptSet, cardClass, matchesRelationship, hiddenFromViewer } from '../dist/index.js';

const AVERY = { userId: 'u-avery', emails: new Set(['avery@harborline.example']) };
const THEO = { userId: 'u-theo', emails: new Set(['theo@harborline.example']) };
const THEO_OPEN = { ...THEO, contentOpen: { personal: new Set(['e-sam']) } };

const card = (ref, over = {}) => ({
  workspace_id: 'ws', ref, kind: 'call', tool: ref.split('/')[2], title: `Call ${ref}`, occurred_at: '2026-11-10T10:00:00Z',
  participants: [{ entity_id: 'u-avery', name: 'Avery', side: 'us' }, { entity_id: 'e-rowan', name: 'Rowan', side: 'them' }],
  account_id: 'e-fernpoint', call_type: 'prospect_discovery', relationship: 'prospect',
  summary: `What was said on ${ref}`, next_step: 'Rowan sends the deck.', facets: ['section:pains'],
  mentions: [{ name: 'Ledgerly', key: 'ledgerly', what: 'competitor' }, { name: 'GrokBot', key: 'grokbot', what: 'competitor' }],
  topics: ['pricing', 'board-deck'], read_status: 'read', owner_user_id: 'u-avery', ...over,
});
const notes = (ref, content, meta = {}) => ({ workspace_id: 'ws', property: `note.${ref}`, invalid_at: null,
  value: { content, metadata: { source_ref: ref, doc_type: 'transcript', owner_user_id: 'u-avery', attendee_emails: [], ...meta } } });

const TRANSCRIPT = ['Avery: hello', 'Rowan: we close the quarter on the 5th', 'Avery: and the budget?', 'Rowan: the budget is approved', 'Avery: great'].join('\n');

const DB = {
  conversations: [
    card('source://wispr/a'),
    card('source://wispr/b', { occurred_at: '2026-11-09T10:00:00Z', topics: ['quarter-end-close'], facets: ['section:goals'] }),
    card('source://wispr/personal', { account_id: null, participants: [{ entity_id: 'u-avery', side: 'us' }, { entity_id: 'e-sam', name: 'Sam', side: 'them' }] }),
    card('source://wispr/team', { account_id: null, participants: [{ entity_id: 'u-avery', side: 'us' }, { entity_id: 'u-theo', side: 'us' }] }),
    card('source://otter/o1', { occurred_at: '2026-11-01T10:00:00Z', topics: ['price-talk'] }),
    card('source://gmail/T9', { kind: 'email_thread', tool: 'gmail', title: 'Re: the secret price', owner_user_id: 'u-avery', occurred_at: '2026-10-30T10:00:00Z' }),
  ],
  // Tracked competitors (Intelligence → Competitors): Ledgerly is one; GrokBot was never added.
  workspace_context_files: [{ workspace_id: 'ws', folder: 'Competitors', title: 'Ledgerly', body: 'What they do…' }],
  conversation_tags: [
    { workspace_id: 'ws', tag: 'pricing', status: 'active', aliases: ['price-talk'] },
    { workspace_id: 'ws', tag: 'board-deck', status: 'candidate', aliases: [] },
    { workspace_id: 'ws', tag: 'quarter-end-close', status: 'active', aliases: [] },
  ],
  claims: [notes('source://otter/o1', 'otter words', { owner_user_id: 'u-avery' }), notes('source://wispr/a', TRANSCRIPT), notes('source://wispr/b', 'x', { attendee_emails: ['theo@harborline.example'] }), notes('source://wispr/team', 'team words')],
  observations: [
    { id: 'm1', workspace_id: 'ws', entity_id: 'e-rowan', property: 'interaction.email_received', observed_at: '2026-11-08T09:00:00Z', owner_user_id: 'u-avery',
      raw: { thread_id: 'T1', from: 'rowan@fernpoint.example', to: ['avery@harborline.example'], subject: 'Deck', text: 'Here is the deck' } },
    { id: 'm2', workspace_id: 'ws', entity_id: 'e-rowan', property: 'interaction.email_sent', observed_at: '2026-11-08T10:00:00Z', owner_user_id: 'u-theo',
      raw: { thread_id: 'T1', from: 'theo@harborline.example', to: ['rowan@fernpoint.example'], subject: 'Re: Deck', text: 'Theo replies alone' } },
  ],
};

const path = (row, col) => col.split(/->>?/).reduce((o, k) => o?.[k], row);
function fakeDb() {
  return {
    from(table) {
      const f = [];
      let lim = Infinity, single = false, cols = null;
      const q = {
        // A plain column list is honoured, so a reader that forgets a column it reads fails here as it
        // would on Postgres (GET-1794). A list with aliases or json paths returns whole rows.
        select(s) { if (typeof s === 'string' && s !== '*' && !/[:>(]/.test(s)) cols = s.split(',').map((c) => c.trim()); return q; },
        eq(c, v) { f.push((r) => path(r, c) === v); return q; },
        in(c, vs) { f.push((r) => vs.includes(path(r, c))); return q; },
        gte(c, v) { f.push((r) => path(r, c) >= v); return q; },
        lte(c, v) { f.push((r) => path(r, c) <= v); return q; },
        lt(c, v) { f.push((r) => path(r, c) < v); return q; },
        like(c, v) { const re = new RegExp(`^${v.split('%').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); f.push((r) => re.test(String(path(r, c) ?? ''))); return q; },
        is(c, v) { f.push((r) => (path(r, c) ?? null) === v); return q; },
        // PostgREST jsonb containment: the value must be JSON text (an object array would serialise as [object Object]).
        contains(c, v) {
          if (typeof v !== 'string') throw new Error('contains on jsonb needs JSON text');
          const want = JSON.parse(v);
          f.push((r) => want.every((x) => (path(r, c) ?? []).some((y) => Object.entries(x).every(([k, w]) => y[k] === w)))); return q;
        },
        neq(c, v) { f.push((r) => path(r, c) !== v); return q; },
        overlaps(c, v) { f.push((r) => (path(r, c) ?? []).some((y) => v.includes(y))); return q; },
        order() { return q; }, range() { return q; },
        limit(n) { lim = n; return q; },
        maybeSingle() { single = true; return q; },
        then(res, rej) {
          const data = (DB[table] ?? []).filter((r) => f.every((fn) => fn(r))).slice(0, lim)
            .map((r) => (cols ? Object.fromEntries(cols.map((c) => [c, r[c]])) : r));
          return Promise.resolve({ data: single ? data[0] ?? null : data, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

const everyAccount = () => true;
const memberBook = (ids) => (id) => ids.includes(id);

test('the owner lists her calls with summaries; tags show only active topics and facets', async () => {
  const { conversations } = await listConversations(fakeDb(), 'ws', {}, { viewer: AVERY, inBook: everyAccount });
  const a = conversations.find((c) => c.ref === 'source://wispr/a');
  assert.equal(a.summary, 'What was said on source://wispr/a');
  assert.deepEqual(a.tags, ['pricing', 'competitor:Ledgerly', 'section:pains'], 'board-deck is a candidate; GrokBot is not a tracked competitor');
  assert.deepEqual(a.mentioned, ['Ledgerly', 'GrokBot'], 'names keep their spelling');
});

test('a teammate not on the call sees that it happened, not what was said', async () => {
  const { conversations } = await listConversations(fakeDb(), 'ws', {}, { viewer: THEO, inBook: everyAccount });
  const a = conversations.find((c) => c.ref === 'source://wispr/a');
  assert.equal(a.summary, null);
  assert.equal(a.next_step, null);
  assert.equal(a.words_private, true);
  assert.equal(conversations.find((c) => c.ref === 'source://wispr/b').summary, 'What was said on source://wispr/b', 'Theo attended b');
  assert.equal(conversations.some((c) => c.ref === 'source://wispr/team'), false, 'a team call he cannot read is not listed');
});

test('"Everyone with access" opens the summary on a company record', async () => {
  const { conversations } = await listConversations(fakeDb(), 'ws', {}, { viewer: THEO_OPEN, inBook: everyAccount });
  assert.equal(conversations.find((c) => c.ref === 'source://wispr/a').summary, 'What was said on source://wispr/a');
});

test("an account outside the book, or someone's personal record, is not listed", async () => {
  const member = await listConversations(fakeDb(), 'ws', {}, { viewer: THEO, inBook: memberBook(['e-other']) });
  assert.equal(member.conversations.some((c) => c.ref === 'source://wispr/a'), false);
  const admin = await listConversations(fakeDb(), 'ws', {}, { viewer: THEO, inBook: (id) => new ExceptSet(['e-sam']).has(id) });
  assert.equal(admin.conversations.some((c) => c.ref === 'source://wispr/personal'), false, 'an admin does not list a personal call');
  assert.equal(admin.conversations.some((c) => c.ref === 'source://wispr/a'), true);
});

test('filters: a tag through its alias (both ways), a facet, an account, a person', async () => {
  const byAlias = await listConversations(fakeDb(), 'ws', { tags: ['Price talk'] }, { viewer: AVERY });
  assert.deepEqual(byAlias.conversations.map((c) => c.ref).sort(),
    ['source://gmail/T9', 'source://otter/o1', 'source://wispr/a', 'source://wispr/personal', 'source://wispr/team']);
  const byTag = await listConversations(fakeDb(), 'ws', { tags: ['pricing'] }, { viewer: AVERY });
  const otter = byTag.conversations.find((c) => c.ref === 'source://otter/o1');
  assert.ok(otter, 'a card written under the alias matches the tag');
  assert.deepEqual(otter.tags.filter((t) => !t.includes(':')), ['pricing'], 'and shows as the tag');
  const byFacet = await listConversations(fakeDb(), 'ws', { tags: ['section:goals'] }, { viewer: AVERY });
  assert.deepEqual(byFacet.conversations.map((c) => c.ref), ['source://wispr/b']);
  const byPerson = await listConversations(fakeDb(), 'ws', { person: 'e-sam' }, { viewer: AVERY });
  assert.deepEqual(byPerson.conversations.map((c) => c.ref), ['source://wispr/personal']);
});

test('the owner reads the transcript, paged, or the passages around a phrase', async () => {
  const whole = await readConversationSource(fakeDb(), 'ws', 'source://wispr/a', { viewer: AVERY });
  assert.equal(whole.content, TRANSCRIPT);
  assert.equal(whole.next_offset, undefined);
  const found = await readConversationSource(fakeDb(), 'ws', 'source://wispr/a', { viewer: AVERY, find: 'budget' });
  assert.equal(found.passages.length, 1, 'two hits close together are one passage');
  assert.match(found.passages[0], /budget is approved/);
});

test('a teammate not on the call gets locked, not the words', async () => {
  const r = await readConversationSource(fakeDb(), 'ws', 'source://wispr/a', { viewer: THEO });
  assert.equal(r.locked, true);
  assert.equal(r.content, undefined);
  const outside = await readConversationSource(fakeDb(), 'ws', 'source://wispr/a', { viewer: AVERY, inBook: memberBook([]) });
  assert.equal(outside.not_found, true, 'outside the book reads as not there');
});

test('an email thread returns only the messages the viewer may read', async () => {
  const avery = await readConversationSource(fakeDb(), 'ws', 'source://gmail/T1', { viewer: AVERY });
  assert.deepEqual(avery.messages.map((m) => m.body), ['Here is the deck']);
  assert.equal(avery.messages_hidden, 1);
  const theo = await readConversationSource(fakeDb(), 'ws', 'source://gmail/T1', { viewer: THEO });
  assert.deepEqual(theo.messages.map((m) => m.body), ['Theo replies alone']);
  const stranger = await readConversationSource(fakeDb(), 'ws', 'source://gmail/T1', { viewer: { userId: 'u-mel', emails: new Set() } });
  assert.equal(stranger.locked, true);
});

test('cardInBook: account, outside people, and team calls decided by the words', () => {
  const c = { account_id: 'e-f', participants: [{ entity_id: 'e-r', side: 'them' }] };
  assert.equal(cardInBook(c, () => true), true);
  assert.equal(cardInBook(c, (id) => id !== 'e-r'), false);
  assert.equal(cardInBook({ account_id: null, participants: [{ entity_id: 'u', side: 'us' }] }, () => true), null);
});

test('passagesAround merges nearby hits and caps at 8', () => {
  assert.deepEqual(passagesAround('a\nb\nc', ''), []);
  const many = Array.from({ length: 100 }, (_, i) => (i % 10 === 0 ? 'hit' : 'x')).join('\n');
  assert.equal(passagesAround(many, 'hit').length, 8);
});

test('a call from a tool not known as a call tool is never read as shared (review finding)', async () => {
  const r = await readConversationSource(fakeDb(), 'ws', 'source://somecorder/x1', { viewer: THEO });
  assert.equal(r.unsupported, true);
  assert.equal(r.content, undefined);
  const otter = await readConversationSource(fakeDb(), 'ws', 'source://otter/o1', { viewer: THEO });
  assert.equal(otter.locked, true, 'otter is a call tool: its words follow the call');
  const mine = await readConversationSource(fakeDb(), 'ws', 'source://otter/o1', { viewer: AVERY });
  assert.equal(mine.content, 'otter words');
});

test("an email card's title is its subject: hidden from who may not read it", async () => {
  const { conversations } = await listConversations(fakeDb(), 'ws', {}, { viewer: { userId: 'u-mel', emails: new Set() }, inBook: () => true });
  const t9 = conversations.find((c) => c.ref === 'source://gmail/T9');
  assert.equal(t9.title, null);
  assert.equal(t9.summary, null);
});

test('paging keeps going until the window is full, so has_more is true while matches remain', async () => {
  const one = await listConversations(fakeDb(), 'ws', { limit: 1 }, { viewer: AVERY });
  assert.equal(one.conversations.length, 1);
  assert.equal(one.has_more, true);
  const next = await listConversations(fakeDb(), 'ws', { limit: 1, offset: 1 }, { viewer: AVERY });
  assert.notEqual(next.conversations[0].ref, one.conversations[0].ref);
});

test('a subject-grouped thread ref is unsupported, not a false not-found', async () => {
  const r = await readConversationSource(fakeDb(), 'ws', 'source://gmail/subj-abc', { viewer: AVERY });
  assert.equal(r.unsupported, true);
});

test('competitor:<name> finds calls naming a tracked competitor, any spelling; an untracked one finds nothing', async () => {
  const hit = await listConversations(fakeDb(), 'ws', { tags: ['competitor:LEDGERLY'] }, { viewer: AVERY });
  assert.ok(hit.conversations.length > 0);
  const miss = await listConversations(fakeDb(), 'ws', { tags: ['competitor:GrokBot'] }, { viewer: AVERY });
  assert.equal(miss.conversations.length, 0);
});

// GET-1434: an agent asking for customer calls got founder-to-founder and partner calls back. The
// relationship filter reads the conversation's class (memoryVisibility), an unknown relationship never
// matches a value, and another member's partner or internal call never comes back at all.
const WORLD = () => {
  const keep = { ...DB };
  const avery = (ref, over) => card(ref, { relationship: null, ...over });
  DB.conversations = [
    avery('source://wispr/cust', { call_type: 'customer', title: 'Fernpoint renewal' }),
    avery('source://wispr/sale', { call_type: 'sale', title: 'Fernpoint discovery' }),
    // The relationship hint said customer; the call itself was the founders talking.
    avery('source://wispr/founders', { call_type: 'internal', relationship: 'customer', account_id: null,
      participants: [{ entity_id: 'u-avery', side: 'us' }, { entity_id: 'u-theo', side: 'us' }], title: 'Avery X Theo' }),
    avery('source://wispr/dom', { call_type: 'partner_planning', title: 'Avery X Dom (partner)' }),
    avery('source://wispr/blank', { call_type: null, title: 'Untitled call' }),
    avery('source://wispr/other', { call_type: 'other', title: 'Teacher call' }),
    // Stamped business on its notes when read (a customer on the call), though the frame said other.
    avery('source://wispr/stamped', { call_type: 'other', title: 'Stamped business' }),
  ];
  DB.claims = [
    notes('source://wispr/dom', 'dom words', { conversation_class: 'partner' }),
    notes('source://wispr/stamped', 'stamped words', { conversation_class: 'business' }),
  ];
  return () => Object.assign(DB, keep);
};
const refs = (out) => out.conversations.map((c) => c.ref).sort();

test('relationship=customer returns only customer conversations, never internal, partner or unknown (GET-1434)', async () => {
  const restore = WORLD();
  try {
    const cust = await listConversations(fakeDb(), 'ws', { relationship: 'customer' }, { viewer: AVERY, inBook: everyAccount });
    assert.deepEqual(refs(cust), ['source://wispr/cust']);
    const prospect = await listConversations(fakeDb(), 'ws', { relationship: 'prospect' }, { viewer: AVERY, inBook: everyAccount });
    assert.deepEqual(refs(prospect), ['source://wispr/sale']);
    const business = await listConversations(fakeDb(), 'ws', { relationship: 'business' }, { viewer: AVERY, inBook: everyAccount });
    assert.deepEqual(refs(business), ['source://wispr/cust', 'source://wispr/sale', 'source://wispr/stamped']);
    const partner = await listConversations(fakeDb(), 'ws', { relationship: 'partner' }, { viewer: AVERY, inBook: everyAccount });
    assert.deepEqual(refs(partner), ['source://wispr/dom']);
    const internal = await listConversations(fakeDb(), 'ws', { relationship: 'internal' }, { viewer: AVERY, inBook: everyAccount });
    assert.deepEqual(refs(internal), ['source://wispr/founders']);
    const vendor = await listConversations(fakeDb(), 'ws', { relationship: 'vendor' }, { viewer: AVERY, inBook: everyAccount });
    assert.deepEqual(refs(vendor), [], 'a value no card carries matches nothing');
  } finally { restore(); }
});

test("another member's partner and internal calls never come back, not even on an account opened to them (GET-1434)", async () => {
  const restore = WORLD();
  try {
    for (const viewer of [THEO, { ...THEO, contentOpen: { personal: new Set() } }]) {
      const all = await listConversations(fakeDb(), 'ws', {}, { viewer, inBook: everyAccount });
      for (const ref of ['source://wispr/dom', 'source://wispr/founders', 'source://wispr/blank', 'source://wispr/other']) {
        assert.equal(all.conversations.some((c) => c.ref === ref), false, `${ref} is Avery's alone`);
      }
      assert.ok(all.conversations.some((c) => c.ref === 'source://wispr/cust'), 'a business call still lists');
      const dom = await readConversationSource(fakeDb(), 'ws', 'source://wispr/dom', { viewer, inBook: everyAccount });
      assert.equal(dom.not_found, true);
      assert.equal(dom.title, undefined);
    }
    const mine = await listConversations(fakeDb(), 'ws', {}, { viewer: AVERY, inBook: everyAccount });
    assert.ok(mine.conversations.some((c) => c.ref === 'source://wispr/dom'), 'the owner keeps her own partner call');
    assert.ok(mine.conversations.some((c) => c.ref === 'source://wispr/founders'));
  } finally { restore(); }
});

test('cardClass and matchesRelationship follow memoryVisibility (GET-1434)', () => {
  assert.equal(cardClass({ call_type: 'internal', relationship: 'customer' }), 'private', 'the frame wins over a stale hint');
  assert.equal(cardClass({ call_type: 'other', relationship: 'prospect' }), 'business');
  assert.equal(cardClass({ call_type: null, relationship: null }), 'private', 'unknown is private');
  assert.equal(cardClass({ call_type: 'sale', memory_visibility: 'private' }), 'private', 'Keep private wins');
  assert.equal(cardClass({ call_type: 'internal' }, { conversation_class: 'partner' }), 'partner', 'the stamp from the read wins');
  assert.equal(matchesRelationship({ call_type: null, relationship: null }, 'customer'), false);
  assert.equal(matchesRelationship({ call_type: 'other', relationship: null }, 'business', { conversation_class: 'business' }), true);
  assert.equal(matchesRelationship({ call_type: 'other', relationship: null }, 'customer', { conversation_class: 'business' }), false, 'business, but not known to be a customer');
  assert.equal(hiddenFromViewer({ call_type: 'partner_planning', owner_user_id: 'u-avery' }, null, THEO, { partnerIsBusiness: true }), false, 'partner calls count as business when the workspace says so');
  assert.equal(hiddenFromViewer({ call_type: 'internal', owner_user_id: 'u-avery' }, { attendee_emails: ['theo@harborline.example'] }, THEO), false, 'an attendee keeps it');
  assert.equal(hiddenFromViewer({ call_type: 'internal', owner_user_id: 'u-avery' }, null, null), false, 'a system job reads everything');
});

test('a filed, unread email card (no class, no owner) is listed to who may read its messages, and to no one else (GET-1746)', async () => {
  const filed = { workspace_id: 'ws', ref: 'source://gmail/T1', kind: 'email_thread', tool: 'gmail', title: 'Deck', occurred_at: '2026-11-08T10:00:00Z',
    participants: [{ entity_id: 'e-rowan', name: 'Rowan', side: 'them' }], account_id: 'e-fernpoint', call_type: null, relationship: null,
    summary: null, next_step: null, facets: [], topics: [], mentions: [], read_status: 'unread', owner_user_id: null };
  DB.conversations.push(filed);
  // The fake db ignores select aliases: give the messages the column readableSourceRefs selects as thread_id.
  for (const m of DB.observations) m.thread_id = m.raw.thread_id;
  try {
    const listed = async (viewer) => (await listConversations(fakeDb(), 'ws', {}, { viewer, inBook: everyAccount })).conversations.find((c) => c.ref === filed.ref);
    assert.equal((await listed(AVERY))?.title, 'Deck', 'a message in her mailbox');
    assert.equal((await listed(THEO))?.read_status, 'unread', 'his own reply is on it');
    const MEL = { userId: 'u-mel', emails: new Set() };
    assert.equal(await listed(MEL), undefined, 'not on it: not even that it happened');
    assert.deepEqual((await readConversationSource(fakeDb(), 'ws', filed.ref, { viewer: AVERY })).messages.map((m) => m.body), ['Here is the deck']);
    assert.equal((await readConversationSource(fakeDb(), 'ws', filed.ref, { viewer: MEL })).not_found, true);
  } finally {
    DB.conversations.splice(DB.conversations.indexOf(filed), 1);
    for (const m of DB.observations) delete m.thread_id;
  }
});
