// Passages and search over them (GET-1272). Invented world: Harborline (us), Fernpoint (them).
//
// Run: node --test packages/core/test/passageSearch.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { passagesOf, fusePassages, searchConversationPassages, writeConversationPassages, PASSAGE_TARGET, recencyWeight, querySpellings } from '../dist/index.js';

test('passages keep whole lines, their speakers, line range and offset into the text', () => {
  const lines = Array.from({ length: 40 }, (_, i) => `${i % 2 ? 'Rowan' : 'Avery'}: line ${i} ${'word '.repeat(10)}`);
  const text = lines.join('\n');
  const ps = passagesOf(text);
  assert.ok(ps.length >= 2);
  for (const p of ps) {
    assert.equal(text.slice(p.char_offset, p.char_offset + p.content.length), p.content, 'offset points at the passage');
    assert.ok(p.content.length <= PASSAGE_TARGET + 200);
  }
  assert.deepEqual(ps[0].speakers.sort(), ['Avery', 'Rowan']);
  assert.equal(ps[0].line_from, 1);
  assert.equal(ps[1].line_from, ps[0].line_to + 1, 'no line dropped or repeated');
  assert.equal(ps.at(-1).line_to, 40);
});

test('one very long line is cut at word boundaries, with true offsets', () => {
  const long = 'Rowan: ' + Array.from({ length: 600 }, (_, i) => `w${i}`).join(' ');
  const text = `Avery: hi\n${long}\nAvery: bye`;
  const ps = passagesOf(text);
  for (const p of ps) assert.equal(text.slice(p.char_offset, p.char_offset + p.content.length), p.content);
  assert.ok(ps.some((p) => p.content.startsWith('Rowan: w0')));
  assert.equal(passagesOf('').length, 0);
});

test('fusion rewards a passage both searches found', () => {
  const a = { id: 'a' }, b = { id: 'b' }, c = { id: 'c' };
  assert.deepEqual(fusePassages([[a, b], [c, b]]).map((p) => p.id)[0], 'b');
});

// ── Search, with the Permissions settings ─────────────────────────────────

const AVERY = { userId: 'u-avery', emails: new Set(['avery@harborline.example']) };
const THEO = { userId: 'u-theo', emails: new Set(['theo@harborline.example']) };
const P = (id, ref, content, ordinal = 0) => ({ id, ref, ordinal, speakers: ['Rowan'], line_from: 1, line_to: 2, char_offset: 0, content });
const DB = {
  conversations: [
    { workspace_id: 'ws', ref: 'source://wispr/a', title: 'Fernpoint intro', occurred_at: '2026-11-10', account_id: 'e-fern', owner_user_id: 'u-avery',
      participants: [{ entity_id: 'e-rowan', side: 'them' }], kind: 'call', tool: 'wispr', topics: [], facets: [], mentions: [], read_status: 'read' },
    { workspace_id: 'ws', ref: 'source://wispr/p', title: 'Personal', occurred_at: '2026-11-09', account_id: null, owner_user_id: 'u-avery',
      participants: [{ entity_id: 'e-sam', side: 'them' }], kind: 'call', tool: 'wispr', topics: [], facets: [], mentions: [], read_status: 'read' },
  ],
  claims: [
    { workspace_id: 'ws', entity_id: 'e-rowan', property: 'note.a', invalid_at: null, value: { metadata: { source_ref: 'source://wispr/a', doc_type: 'transcript', owner_user_id: 'u-avery' } } },
    { workspace_id: 'ws', entity_id: 'e-sam', property: 'note.p', invalid_at: null, value: { metadata: { source_ref: 'source://wispr/p', doc_type: 'transcript', owner_user_id: 'u-avery' } } },
  ],
  conversation_tags: [], workspace_context_files: [], name_corrections: [],
  fts: [P('1', 'source://wispr/a', 'Rowan: the budget is approved for Q1', 0), P('2', 'source://wispr/a', 'Rowan: budget again', 1),
    P('3', 'source://wispr/a', 'Rowan: budget a third time', 2), P('4', 'source://wispr/p', 'Sam: my budget at home', 0)],
};
const path = (row, col) => col.split(/->>?/).reduce((o, k) => o?.[k], row);
function fakeDb() {
  return {
    rpc(name, args) {
      if (name === 'replace_conversation_passages') { DB.replaced = args; return Promise.resolve({ data: args.p_rows.length, error: null }); }
      if (name === 'search_conversation_cards_fts') {
        const rows = (DB.cardHits ?? []).filter((r) => !args.p_refs || args.p_refs.includes(r.ref));
        return Promise.resolve({ data: rows, error: null });
      }
      if (name === 'search_conversation_cards') return Promise.resolve({ data: [], error: null });
      if (name === 'search_conversation_passages' && DB.semanticTimeout) return Promise.resolve({ data: null, error: { message: 'canceling statement due to statement timeout' } });
      DB.queries = [...(DB.queries ?? []), args.p_query];
      const words = (args.p_query ?? '').toLowerCase().split(/\s+/);
      const rows = name.endsWith('_fts') ? DB.fts.filter((p) => !args.p_refs || args.p_refs.includes(p.ref))
        .filter((p) => !DB.matchWords || words.some((w) => p.content.toLowerCase().includes(w))).slice(0, args.p_limit) : [];
      return Promise.resolve({ data: rows, error: null });
    },
    from(table) {
      const f = [];
      let single = false;
      const q = {
        select() { return q; }, order() { return q; }, range() { return q; }, limit() { return q; },
        eq(c, v) { f.push((r) => path(r, c) === v); return q; }, neq(c, v) { f.push((r) => path(r, c) !== v); return q; },
        in(c, vs) { f.push((r) => vs.includes(path(r, c))); return q; },
        gte(c, v) { f.push((r) => path(r, c) >= v); return q; }, lt(c, v) { f.push((r) => path(r, c) < v); return q; },
        like(c, v) { const re = new RegExp(`^${String(v).split('%').map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`); f.push((r) => re.test(String(path(r, c) ?? ''))); return q; },
        lte(c, v) { f.push((r) => path(r, c) <= v); return q; },
        is(c, v) { f.push((r) => (path(r, c) ?? null) === v); return q; },
        overlaps() { return q; }, contains() { return q; },
        maybeSingle() { single = true; return q; },
        then(res, rej) {
          const data = (DB[table] ?? []).filter((r) => f.every((fn) => fn(r))).map((r) => (table === 'claims' && r.value ? { ...r, ref: r.value.metadata?.source_ref } : r));
          return Promise.resolve({ data: single ? data[0] ?? null : data, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

test('the owner finds the sentence, at most two passages per call, with ref and offset', async () => {
  const { passages } = await searchConversationPassages(fakeDb(), 'ws', 'budget', {}, { viewer: AVERY });
  const fern = passages.filter((p) => p.ref === 'source://wispr/a');
  assert.equal(fern.length, 2);
  assert.equal(fern[0].passage, 'Rowan: the budget is approved for Q1');
  assert.equal(fern[0].offset, 0);
  assert.equal(fern[0].title, 'Fernpoint intro');
});

test('a teammate not on the call gets nothing from it, not even that it matched', async () => {
  const out = await searchConversationPassages(fakeDb(), 'ws', 'budget', {}, { viewer: THEO });
  assert.deepEqual(out.passages, []);
});

test("someone's personal record is out of the book, for the owner's teammates and admins alike", async () => {
  const adminBook = (id) => id !== 'e-sam';
  const { passages } = await searchConversationPassages(fakeDb(), 'ws', 'budget', {}, { viewer: AVERY, inBook: adminBook });
  assert.equal(passages.some((p) => p.ref === 'source://wispr/p'), false);
  assert.equal(passages.some((p) => p.ref === 'source://wispr/a'), true);
});

test('a card filter narrows the search to those conversations', async () => {
  const { passages } = await searchConversationPassages(fakeDb(), 'ws', 'budget', { account: 'e-fern' }, { viewer: AVERY });
  assert.ok(passages.length > 0);
  assert.ok(passages.every((p) => p.ref === 'source://wispr/a'));
});

test('an empty query searches nothing', async () => {
  assert.deepEqual((await searchConversationPassages(fakeDb(), 'ws', '  ', {}, { viewer: AVERY })).passages, []);
});

test('leading blank lines and indentation do not shift the offset or the first line (review)', () => {
  for (const text of ['\n\n  Alice: hi there', '   Alice: indented\nBob: next', '\r\nAlice: crlf\r\nBob: two']) {
    for (const p of passagesOf(text)) {
      assert.ok(text.startsWith(p.content, p.char_offset), JSON.stringify({ text, p }));
      assert.ok(text.split('\n')[p.line_from - 1].includes(p.content.split('\n')[0].trim()), 'line_from is the first line with words');
    }
  }
});

test("when the top hits are others' calls, search looks deeper instead of answering nothing (review)", async () => {
  const saved = DB.fts;
  DB.conversations.push({ workspace_id: 'ws', ref: 'source://wispr/theirs', title: 'Not yours', occurred_at: '2026-11-11', account_id: 'e-fern',
    owner_user_id: 'u-theo', participants: [{ entity_id: 'e-rowan', side: 'them' }], kind: 'call', tool: 'wispr', topics: [], facets: [], mentions: [], read_status: 'read' });
  DB.claims.push({ workspace_id: 'ws', entity_id: 'e-rowan', property: 'note.t', invalid_at: null, value: { metadata: { source_ref: 'source://wispr/theirs', doc_type: 'transcript', owner_user_id: 'u-theo' } } });
  DB.fts = [...Array.from({ length: 60 }, (_, i) => P(`t${i}`, 'source://wispr/theirs', `budget ${i}`, i)), P('mine', 'source://wispr/a', 'Rowan: my budget line', 0)];
  try {
    const { passages } = await searchConversationPassages(fakeDb(), 'ws', 'budget', {}, { viewer: AVERY });
    assert.deepEqual(passages.map((p) => p.passage), ['Rowan: my budget line']);
  } finally { DB.fts = saved; DB.conversations.pop(); DB.claims.pop(); }
});

test("a call's passages are replaced in one call to the database, embeddings as vectors or null", async () => {
  const n = await writeConversationPassages(fakeDb(), 'ws', 'source://wispr/a', 'Avery: hello\nRowan: the budget');
  assert.equal(n, 1);
  assert.equal(DB.replaced.p_ref, 'source://wispr/a');
  assert.equal(DB.replaced.p_rows[0].embedding, null, 'no embedding key in tests: full-text only');
  assert.equal(DB.replaced.p_rows[0].content, 'Avery: hello\nRowan: the budget');
});

// ── Recency, card summaries, name spellings ───────────────────────────────

test('recency: today counts fully, a month ago about half, an old call never below a floor', () => {
  const now = Date.parse('2026-11-12T00:00:00Z');
  assert.equal(recencyWeight('2026-11-12T00:00:00Z', now), 1);
  assert.ok(Math.abs(recencyWeight('2026-10-13T00:00:00Z', now) - 0.625) < 0.01);
  assert.ok(recencyWeight('2025-01-01T00:00:00Z', now) >= 0.25);
  assert.equal(recencyWeight(null, now), 0.25);
});

test('a query is also tried as a transcript heard it', () => {
  const fix = [{ heard: 'North Star', means: 'Root' }, { heard: 'GrowthBot', means: 'GrokBot' }];
  assert.deepEqual(querySpellings('where should Root go', fix), ['where should Root go', 'where should North Star go']);
  assert.deepEqual(querySpellings('root vs grokbot', fix).length, 4);
  assert.deepEqual(querySpellings('pricing', fix), ['pricing']);
});

test("a newer call on the same question outranks an older one with the stronger hit", async () => {
  const saved = { fts: DB.fts, conv: DB.conversations };
  DB.conversations = [
    { ...saved.conv[0], ref: 'source://wispr/old', title: 'Old split call', occurred_at: '2026-09-01T10:00:00Z' },
    { ...saved.conv[0], ref: 'source://wispr/new', title: 'Tonight', occurred_at: new Date().toISOString() },
  ];
  DB.claims.push(
    { workspace_id: 'ws', entity_id: 'e-rowan', property: 'note.o', invalid_at: null, value: { metadata: { source_ref: 'source://wispr/old', doc_type: 'transcript', owner_user_id: 'u-avery' } } },
    { workspace_id: 'ws', entity_id: 'e-rowan', property: 'note.n', invalid_at: null, value: { metadata: { source_ref: 'source://wispr/new', doc_type: 'transcript', owner_user_id: 'u-avery' } } });
  DB.fts = [P('o1', 'source://wispr/old', 'we should split into two products'), P('n1', 'source://wispr/new', 'maybe we split again, sales closing first')];
  try {
    const fresh = await searchConversationPassages(fakeDb(), 'ws', 'split', {}, { viewer: AVERY });
    assert.equal(fresh.passages[0].title, 'Tonight');
    const history = await searchConversationPassages(fakeDb(), 'ws', 'split', { recency: false }, { viewer: AVERY });
    assert.equal(history.passages[0].title, 'Old split call', 'recency off: the stronger hit wins');
  } finally { DB.fts = saved.fts; DB.conversations = saved.conv; DB.claims.splice(-2); }
});

test("a card whose summary answers the question comes back as the call's summary", async () => {
  const saved = DB.fts;
  DB.fts = [];
  DB.conversations[0].summary = 'Founders weigh pivot options for the product.';
  DB.cardHits = [{ ref: 'source://wispr/a', score: 0.5 }];
  try {
    const { passages } = await searchConversationPassages(fakeDb(), 'ws', 'pivot options', {}, { viewer: AVERY });
    assert.equal(passages[0].kind, 'summary');
    assert.equal(passages[0].passage, 'Founders weigh pivot options for the product.');
    const outsider = await searchConversationPassages(fakeDb(), 'ws', 'pivot options', {}, { viewer: THEO });
    assert.deepEqual(outsider.passages, [], 'a summary is the call\'s words: same rule');
  } finally { DB.fts = saved; DB.cardHits = []; delete DB.conversations[0].summary; }
});

test('name corrections make a misheard transcript findable', async () => {
  const saved = DB.fts;
  DB.matchWords = true;
  DB.name_corrections = [{ workspace_id: 'ws', heard: 'OpenNoose', means: 'Root' }];
  DB.fts = [P('h1', 'source://wispr/a', 'Rhea: OpenNoose should focus on closing deals')];
  try {
    const { passages } = await searchConversationPassages(fakeDb(), 'ws', 'Root', {}, { viewer: AVERY });
    assert.match(passages[0].passage, /OpenNoose should focus/);
  } finally { DB.fts = saved; DB.matchWords = false; DB.name_corrections = []; }
});

test('a meaning search that times out leaves the word search standing, and says so', async () => {
  // A real embedding call, stubbed: so the meaning search actually runs, and times out.
  const prevKey = process.env.OPENAI_API_KEY, prevFetch = globalThis.fetch;
  process.env.OPENAI_API_KEY = 'test';
  globalThis.fetch = async () => ({ ok: true, json: async () => ({ data: [{ index: 0, embedding: [0.1, 0.2] }] }) });
  DB.semanticTimeout = true;
  try {
    const r = await searchConversationPassages(fakeDb(), 'ws', 'budget', {}, { viewer: AVERY });
    assert.ok(r.passages.length > 0, 'the word hits still come back');
    assert.equal(r.semantic, false, 'and the answer says it was words only');
    DB.semanticTimeout = false;
    const ok = await searchConversationPassages(fakeDb(), 'ws', 'budget', {}, { viewer: AVERY });
    assert.equal(ok.semantic, true);
  } finally {
    DB.semanticTimeout = false; globalThis.fetch = prevFetch;
    if (prevKey === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevKey;
  }
});

// GET-1434: another member's partner call on an account opened to the team is not a hit.
test("a partner call is its owner's: no passage from it for a teammate, even with the account's content open", async () => {
  const keep = { conversations: DB.conversations, claims: DB.claims, fts: DB.fts };
  DB.conversations = [...DB.conversations, { workspace_id: 'ws', ref: 'source://wispr/dom', title: 'Avery X Dom', occurred_at: '2026-11-10', account_id: 'e-fern',
    owner_user_id: 'u-avery', call_type: 'partner_planning', participants: [{ entity_id: 'e-dom', side: 'them' }], kind: 'call', tool: 'wispr', topics: [], facets: [], mentions: [], read_status: 'read' }];
  DB.conversations[0] = { ...DB.conversations[0], call_type: 'sale' };
  DB.claims = [...DB.claims, { workspace_id: 'ws', entity_id: 'e-dom', property: 'note.dom', invalid_at: null,
    value: { metadata: { source_ref: 'source://wispr/dom', doc_type: 'transcript', owner_user_id: 'u-avery', conversation_class: 'partner' } } }];
  DB.fts = [...DB.fts, P('9', 'source://wispr/dom', 'Dom: the partner budget split', 0)];
  try {
    const open = { ...THEO, contentOpen: { personal: new Set() } };
    const { passages } = await searchConversationPassages(fakeDb(), 'ws', 'budget', {}, { viewer: open });
    assert.equal(passages.some((p) => p.ref === 'source://wispr/dom'), false);
    assert.equal(passages.some((p) => p.ref === 'source://wispr/a'), true, 'the open business call still answers');
    const mine = await searchConversationPassages(fakeDb(), 'ws', 'budget', {}, { viewer: AVERY });
    assert.equal(mine.passages.some((p) => p.ref === 'source://wispr/dom'), true);
  } finally { Object.assign(DB, keep); }
});
