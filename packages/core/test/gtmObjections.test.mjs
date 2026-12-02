// GTM skills, Objections first (GET-1383): pages kept current (same page, a new version), objections
// read from memory and grouped, the live Objections dashboard layout, "Likely objections" in the
// pre-meeting brief (there when memory has them, gone when it doesn't), and the memory step that hands
// coaching the Objection playbook page.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/gtmObjections.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeDocument, pageKeyOf, livingSeries, findLivingPage } from '../dist/db/documents.js';
import { groupObjections, boardTotals, boardText, objectionFact, likelyObjectionsFrom, likelyObjectionsText, answerFromPage, objectionPeriod, LIKELY_OBJECTIONS_RULE, OBJECTION_PAGE_KEY } from '../dist/services/objections.mjs';
import { dashboardFor, DASHBOARD_TEMPLATES } from '../dist/services/workflowDashboards.mjs';
import { memorySpec } from '../dist/services/workflowMemory.mjs';
import { buyerVerdict, isBuyerObjection, loadBuyerObjections, buyerObjectionPointIds, objectionsBoard, likelyObjections } from '../dist/services/objections.mjs';
import { guardTags, buyerMayObject, PULSE_TAGS } from '../dist/memory/topics.mjs';
import { JOB_PROMPTS, livingPageOf, readMemory, makeArtifactForTest } from '../dist/services/automationRun.mjs';

// ── A small in-memory database: enough of PostgREST's chain for these reads and writes ──
function memDb(seed = {}) {
  const tables = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map(r => ({ ...r }))]));
  let n = 0;
  const rowsOf = (t) => (tables[t] ??= []);
  const get = (row, key) => key.split('->>').reduce((v, k, i) => (v == null ? v : i === 0 ? v[k.split('->')[0]] : v[k]), row);
  const db = {
    tables,
    from(table) {
      const filters = [];
      let op = 'select', payload = null, limit = Infinity, order = null;
      const q = {
        select: () => q,
        insert: (r) => { op = 'insert'; payload = r; return q; },
        update: (r) => { op = 'update'; payload = r; return q; },
        upsert: (r) => { op = 'insert'; payload = r; return q; },
        delete: () => { op = 'delete'; return q; },
        not: (k, o, v) => { filters.push(r => !(o === 'is' ? (get(r, k) ?? null) === v : String(get(r, k)) === String(v))); return q; },
        eq: (k, v) => { filters.push(r => String(get(r, k)) === String(v)); return q; },
        neq: (k, v) => { filters.push(r => String(get(r, k)) !== String(v)); return q; },
        is: (k, v) => { filters.push(r => (get(r, k) ?? null) === v); return q; },
        in: (k, vs) => { filters.push(r => vs.map(String).includes(String(get(r, k)))); return q; },
        gte: (k, v) => { filters.push(r => String(get(r, k) ?? '') >= String(v)); return q; },
        lt: (k, v) => { filters.push(r => String(get(r, k) ?? '') < String(v)); return q; },
        lte: (k, v) => { filters.push(r => String(get(r, k) ?? '') <= String(v)); return q; },
        like: (k, v) => { const re = new RegExp(`^${String(v).replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*')}$`); filters.push(r => re.test(String(get(r, k) ?? ''))); return q; },
        ilike: () => q, or: () => q, overlaps: () => q,
        contains: (k, v) => { filters.push(r => (Array.isArray(v) ? v : []).every(x => (get(r, k) ?? []).includes(x))); return q; },
        order: (k, o = {}) => { order = { k, asc: o.ascending !== false }; return q; },
        limit: (x) => { limit = x; return q; },
        range: (a, b) => { limit = b - a + 1; return q; },
        single: async () => { const r = await run(); return { data: (Array.isArray(r) ? r[0] : r) ?? null, error: null }; },
        maybeSingle: async () => { const r = await run(); return { data: (Array.isArray(r) ? r[0] : r) ?? null, error: null }; },
        then: (ok, bad) => run().then(data => ({ data, error: null })).then(ok, bad),
      };
      const match = (r) => filters.every(f => f(r));
      async function run() {
        const rows = rowsOf(table);
        if (op === 'insert') {
          const list = (Array.isArray(payload) ? payload : [payload]).map(r => ({ id: r.id ?? `${table}-${++n}`, ...r }));
          rows.push(...list);
          return list;
        }
        if (op === 'delete') { tables[table] = rows.filter(r => !match(r)); return []; }
        if (op === 'update') {
          const hit = rows.filter(match);
          for (const r of hit) Object.assign(r, payload);
          return hit;
        }
        let out = rows.filter(match);
        if (order) out = [...out].sort((a, b) => (String(get(a, order.k) ?? '') < String(get(b, order.k) ?? '') ? -1 : 1) * (order.asc ? 1 : -1));
        return out.slice(0, limit);
      }
      return q;
    },
  };
  return db;
}

// ── Pages kept current ──────────────────────────────────────────────────────

test('a page key is cleaned, and its series is page:<key>', () => {
  assert.equal(pageKeyOf('Objection Playbook'), 'objection-playbook');
  assert.equal(pageKeyOf('win-loss-report-Q3 2026'), 'win-loss-report-q3-2026');
  assert.equal(pageKeyOf('  '), null);
  assert.equal(livingSeries('objection-playbook'), 'page:objection-playbook');
});

test('a page kept current: the second write is the same page, the next version, the old text kept', async () => {
  const db = memDb();
  const first = await writeDocument(db, 'ws', { kind: 'report', title: 'Objection playbook', sections: [{ label: 'Security', body: 'Answer: SOC 2 report.' }],
    sources: [{ system: 'gong', ref: 'source://gong/c1', quote: 'Who hosts this?' }], writtenBy: 'automation', pageKey: OBJECTION_PAGE_KEY });
  assert.equal(first.version, 1);
  assert.equal(first.series, 'page:objection-playbook');
  const second = await writeDocument(db, 'ws', { kind: 'report', title: 'Objection playbook', sections: [{ label: 'Security', body: 'Answer: EU hosting, then the SOC 2 report.' }],
    sources: [], writtenBy: 'automation', pageKey: OBJECTION_PAGE_KEY });
  assert.equal(second.id, first.id, 'same page id');
  assert.equal(second.version, 2);
  const docs = db.tables.documents;
  assert.equal(docs.filter(d => d.status === 'live').length, 1, 'one live page');
  const old = docs.find(d => d.status === 'superseded');
  assert.equal(old.version, 1);
  assert.match(old.body_md, /SOC 2 report/);
  assert.equal(second.supersedes_id, old.id, 'the version chain points at the old text');
  // The old version keeps its evidence; the page has the new text.
  assert.ok(db.tables.document_sources.every(s => s.document_id === old.id));
  assert.match(docs.find(d => d.id === first.id).body_md, /EU hosting/);
  // The same text again: no new version.
  const third = await writeDocument(db, 'ws', { kind: 'report', title: 'Objection playbook', sections: [{ label: 'Security', body: 'Answer: EU hosting, then the SOC 2 report.' }], sources: [], pageKey: OBJECTION_PAGE_KEY });
  assert.equal(third.version, 2);
  assert.equal(db.tables.documents.length, 2);
  assert.equal((await findLivingPage(db, 'ws', 'objection-playbook')).id, first.id);
});

test('a report kept current in its own series (Win/loss) is found by series and title', async () => {
  const db = memDb();
  const a = await writeDocument(db, 'ws', { kind: 'report', title: 'Win/loss report · Q3 2026', series: 'win_loss', sections: [{ label: 'Summary', body: 'v1' }], pageKey: 'win-loss-report-Q3 2026' });
  const b = await writeDocument(db, 'ws', { kind: 'report', title: 'Win/loss report · Q3 2026', series: 'win_loss', sections: [{ label: 'Summary', body: 'v2' }], pageKey: 'win-loss-report-Q3 2026' });
  assert.equal(b.id, a.id);
  assert.equal(b.version, 2);
  assert.equal(db.tables.documents.find(d => d.id === a.id).series, 'win_loss', 'stays in its series');
  const c = await writeDocument(db, 'ws', { kind: 'report', title: 'Win/loss report · Q4 2026', series: 'win_loss', sections: [{ label: 'Summary', body: 'q4' }], pageKey: 'win-loss-report-Q4 2026' });
  assert.notEqual(c.id, a.id, 'another quarter is another page');
});

test('an AI step keeps a page: true, a key, or { key, title }', () => {
  const auto = { id: 'wf1', name: 'Objections' };
  assert.equal(livingPageOf({}, auto, { id: 'a' }), null);
  assert.deepEqual(livingPageOf({ page: true }, auto, { id: 'a' }), { key: 'wf-wf1-a', title: 'Objections' });
  assert.deepEqual(livingPageOf({ page: 'objection-playbook', page_title: 'Objection playbook' }, auto, { id: 'a' }), { key: 'objection-playbook', title: 'Objection playbook' });
  assert.deepEqual(livingPageOf({ page: { key: 'objection-playbook', title: 'Objection playbook' } }, auto, { id: 'a' }), { key: 'objection-playbook', title: 'Objection playbook' });
});

// ── Objections from memory ──────────────────────────────────────────────────

const NOW = Date.parse('2026-11-16T12:00:00Z');
const period = objectionPeriod('quarter', NOW);
const day = (d) => `2026-${d}T10:00:00Z`;
const fact = (id, entity, said, quote, extra = {}) => ({ id, entity_id: entity, text: `pushback ${id}`, quote, speaker: 'Mara Lind', source_title: `Call ${id}`, source_ref: `source://granola/${id}`, said_at: said, ...extra });
const FACTS = [
  fact('f1', 'p-harbor', day('10-02'), 'Our data cannot leave the EU.'),
  fact('f2', 'c-fern', day('10-20'), 'Legal will ask who hosts this before anything else.'),
  fact('f3', 'c-fern', day('11-01'), 'Again: where is the data?'),
  fact('f4', 'c-lumen', day('09-01'), 'Too expensive for one team.'),
  fact('f5', 'c-lumen', day('07-01'), 'Price is high.'),
  fact('f6', 'c-lumen', day('06-01'), 'Price again.'),
];
const POINTS = [
  { topic: 'Data and security', source_claim_ids: ['f1', 'f2', 'f3'] },
  { topic: 'Pricing', source_claim_ids: ['f4', 'f5', 'f6'] },
];
const companyOf = (id) => ({ 'p-harbor': 'c-harbor' }[id] ?? id);
const names = new Map([['c-harbor', 'Harborline'], ['c-fern', 'Fernpoint'], ['c-lumen', 'Lumen Labs']]);
const deals = [{ id: 'd1', name: 'Fernpoint expansion', account_id: 'c-fern', stage: 'Proposal', amount: 40000, last_activity_at: day('10-01') },
  { id: 'd2', name: 'Lumen pilot', account_id: 'c-lumen', stage: 'Demo', amount: 9000, last_activity_at: day('11-15') }];

test('objections group by Pulse topic: accounts, not mentions; new and rising; two quotes from two accounts; stuck deals', () => {
  const list = groupObjections({ facts: FACTS, points: POINTS, companyOf, names, deals, period, now: NOW });
  assert.deepEqual(list.map(o => o.objection), ['Data and security', 'Pricing']);
  const sec = list[0];
  assert.equal(sec.accounts, 2);
  assert.equal(sec.said, 3);
  assert.equal(sec.trend, 'new');
  assert.deepEqual(sec.quotes.map(q => q.account).sort(), ['Fernpoint', 'Harborline'], 'two quotes, two accounts');
  assert.ok(sec.quotes.every(q => q.ref && q.source));
  assert.deepEqual(sec.deals_stuck.map(d => d.name), ['Fernpoint expansion'], 'no activity in 14+ days');
  const price = list[1];
  assert.equal(price.said, 1);
  assert.equal(price.before, 2);
  assert.equal(price.trend, 'falling');
  assert.deepEqual(price.deals_stuck, [], 'a deal with fresh activity is not stuck');
  const t = boardTotals(list);
  assert.deepEqual(t, { objections: 2, said: 4, new: 1, rising: 0, deals_stuck: 1 });
  assert.match(boardText({ period: { from: '2026-08-16', to: '2026-11-16' }, totals: t, objections: list }), /## Data and security: 3 times, 2 accounts, new/);
});

test('a fact is an objection only when memory filed it as one', () => {
  assert.equal(objectionFact({ id: 'x', value: { category: 'pain', content: 'slow' } }), null);
  const f = objectionFact({ id: 'x', entity_id: 'e', valid_from: '2026-10-01', value: { category: 'objection', content: 'No EU hosting', metadata: { quote: 'Who hosts it?', source_ref: 'source://gong/1' } } });
  assert.equal(f.quote, 'Who hosts it?');
  assert.equal(f.said_at, '2026-10-01');
});

// ── The Objections dashboard ────────────────────────────────────────────────

test('the objections dashboard layout reads memory live, never a table', () => {
  assert.ok(DASHBOARD_TEMPLATES.includes('objections'));
  const d = dashboardFor({ template: 'objections' });
  assert.equal(d.title, 'Objections');
  assert.deepEqual(d.data_sources, ['objections']);
  assert.match(d.html, /ownable\.query\("objections", \{ since: since \|\| "quarter" \}\)/);
  for (const t of ['Top objections', 'Rising and new', 'Best quotes', 'Deals stuck']) assert.ok(d.html.includes(t), t);
  assert.ok(!/—/.test(d.html), 'no em dashes');
  assert.ok(!/ownable\.aggregate\(/.test(d.html.split('<script>')[1]), 'no table aggregate');
});

// ── Likely objections in the pre-meeting brief ──────────────────────────────

const PAGE = { title: 'Objection playbook', sections: [
  { label: 'Data and security', body: '- What buyers say: "Who hosts this?"\n- Answer that worked: EU hosting in Frankfurt, then the SOC 2 report. Proven.' },
  { label: 'Pricing', body: '- Answer that worked: start with one team. Hunch.' },
] };

test('the playbook page answers an objection by its heading', () => {
  assert.equal(answerFromPage(PAGE, 'Data and security').answer, 'EU hosting in Frankfurt, then the SOC 2 report. Proven.');
  assert.equal(answerFromPage(PAGE, 'Integrations'), null);
  assert.equal(answerFromPage(null, 'Pricing'), null);
});

test('likely objections: what this account raised before (dated, quoted) and what similar accounts raise, with the answer', () => {
  const themeOf = new Map([['f1', 'Data and security'], ['f2', 'Data and security'], ['f3', 'Data and security'], ['f4', 'Pricing'], ['o1', 'Pricing'], ['o2', 'Pricing']]);
  const lo = likelyObjectionsFrom({
    own: [FACTS[0]], accountId: 'c-harbor', themeOf, page: PAGE, companyOf,
    others: [{ id: 'o1', entity_id: 'c-fern', quote: 'Too pricey' }, { id: 'o2', entity_id: 'c-lumen', quote: 'Over budget' }, { id: 'f2', entity_id: 'c-fern' }],
  });
  assert.equal(lo.own.length, 1);
  assert.equal(lo.own[0].objection, 'Data and security');
  assert.equal(lo.own[0].said_at, '2026-10-02');
  assert.equal(lo.own[0].quote, 'Our data cannot leave the EU.');
  assert.match(lo.own[0].answer, /EU hosting/);
  assert.deepEqual(lo.similar.map(s => [s.objection, s.accounts]), [['Pricing', 2]], 'what this account already raised is not repeated');
  const text = likelyObjectionsText(lo);
  assert.match(text, /Raised before: Data and security \(2026-10-02\)\. "Our data cannot leave the EU\."/);
  assert.match(text, /Similar accounts raise: Pricing \(2 accounts this quarter\)\. Answer that worked: start with one team/);
  assert.equal(likelyObjectionsFrom({ own: [], others: [], themeOf }), null, 'nothing in memory: no section');
});

test('the brief job asks for the section only when there is material for it', () => {
  assert.ok(JOB_PROMPTS.premeeting_brief.includes(LIKELY_OBJECTIONS_RULE));
  assert.match(LIKELY_OBJECTIONS_RULE, /When likely_objections is missing, leave the section out entirely/);
});

const claim = (id, entity, said, content, quote) => ({ id, workspace_id: 'ws', entity_id: entity, property: `note.${id}`, invalid_at: null, valid_from: said, computed_at: said,
  value: { category: 'objection', label: content, content, metadata: { quote, source_ref: `source://granola/${id}`, source_title: `Call ${id}`, speaker: 'Mara Lind' } } });

test('a pre-meeting brief carries likely objections when memory has them', async () => {
  const db = memDb({
    companies: [{ id: 'c-harbor', workspace_id: 'ws', name: 'Harborline', domain: 'harborline.example' }],
    contacts: [],
    claims: [claim('k1', 'c-harbor', '2026-10-02T10:00:00Z', 'Data must stay in the EU', 'Our data cannot leave the EU.')],
    memory_beliefs: [{ id: 'b1', workspace_id: 'ws', status: 'current', scope_entity_id: null, topic_id: 't1', text: 'EU data', source_claim_ids: ['k1'], tags: ['objection'] }],
    memory_topics: [{ id: 't1', workspace_id: 'ws', name: 'Data and security' }],
    documents: [{ id: 'pg', workspace_id: 'ws', series: 'page:objection-playbook', status: 'live', title: 'Objection playbook', version: 3, sections: PAGE.sections }],
  });
  const r = await makeArtifactForTest(db, 'ws', { artifact: null, entityId: 'c-harbor', stage: 'before_meeting', prompt: JOB_PROMPTS.premeeting_brief, materialOnly: true, job: 'premeeting_brief' });
  assert.match(r.material.likely_objections, /Raised before: Data and security \(2026-10-02\)\. "Our data cannot leave the EU\."/);
  assert.match(r.material.likely_objections, /Answer that worked: EU hosting in Frankfurt/);
});

test('a pre-meeting brief has no likely objections when memory has none, and other jobs never get them', async () => {
  const db = memDb({ companies: [{ id: 'c-harbor', workspace_id: 'ws', name: 'Harborline' }], claims: [] });
  const none = await makeArtifactForTest(db, 'ws', { artifact: null, entityId: 'c-harbor', stage: 'before_meeting', prompt: JOB_PROMPTS.premeeting_brief, materialOnly: true, job: 'premeeting_brief' });
  assert.equal('likely_objections' in none.material, false);
  const db2 = memDb({ companies: [{ id: 'c-harbor', workspace_id: 'ws', name: 'Harborline' }], claims: [claim('k1', 'c-harbor', '2026-10-02T10:00:00Z', 'EU', 'Our data cannot leave the EU.')] });
  const handoff = await makeArtifactForTest(db2, 'ws', { artifact: null, entityId: 'c-harbor', stage: 'closed_won', prompt: JOB_PROMPTS.deal_handoff, materialOnly: true, job: 'deal_handoff' });
  assert.equal('likely_objections' in handoff.material, false);
});

// ── Memory: objections and pages kept current ───────────────────────────────

test('the memory step reads objections and pages kept current', () => {
  assert.deepEqual(memorySpec({ objections: { since: 'month' }, pages: ['objection-playbook', 'objection-playbook', 'Bad Key!'] }),
    { tools: true, objections: { since: 'month' }, pages: ['objection-playbook'] });
  assert.deepEqual(memorySpec({ objections: true }).objections, { since: 'quarter' });
});

test('coaching finds the Objection playbook page: the memory step hands it to the AI step', async () => {
  const db = memDb({ documents: [{ id: 'pg', workspace_id: 'ws', series: 'page:objection-playbook', status: 'live', title: 'Objection playbook', version: 4,
    created_at: '2026-11-01', body_md: '## Data and security\n\nAnswer that worked: EU hosting in Frankfurt.' }] });
  const m = await readMemory(db, 'ws', memorySpec({ pages: ['objection-playbook'] }), {});
  assert.match(m.primer, /The current "Objection playbook" page \(version 4\)/);
  assert.match(m.primer, /EU hosting in Frankfurt/);
  assert.equal(m.found, '1 page');
  // Neither brain items nor a page (GET-1409): the GTM Brain's Objections are read, and are empty.
  const empty = await readMemory(memDb(), 'ws', memorySpec({ pages: ['objection-playbook'] }), {});
  assert.match(empty.primer, /The GTM Brain's Objections\n\nNothing there yet\./);
  assert.doesNotMatch(empty.primer, /None yet: this is the first version/);
});

test('the memory step reads the period\'s objections, grouped, for the playbook page', async () => {
  const db = memDb({
    claims: [claim('k1', 'c-fern', new Date(Date.now() - 5 * 86_400_000).toISOString(), 'Who hosts it', 'Legal will ask who hosts this.')],
    companies: [{ id: 'c-fern', workspace_id: 'ws', name: 'Fernpoint' }], contacts: [],
    memory_beliefs: [{ id: 'b1', workspace_id: 'ws', status: 'current', scope_entity_id: null, topic_id: 't1', text: 'hosting', source_claim_ids: ['k1'], tags: ['objection'] }],
    memory_topics: [{ id: 't1', workspace_id: 'ws', name: 'Data and security' }],
  });
  const m = await readMemory(db, 'ws', memorySpec({ objections: { since: 'quarter' } }), {});
  assert.match(m.primer, /## Data and security: 1 time, 1 account, new/);
  assert.match(m.primer, /"Legal will ask who hosts this\." \(Mara Lind, Fernpoint\)/);
  assert.equal(m.counts.objections, 1);
});

test('a workflow AI step with a page rewrites that one page each run, never a new page', async () => {
  // Any page but the Objection playbook: that one writes the GTM Brain since GET-1409 (brainWorkflow.test.mjs).
  const { registerAnthropicClient } = await import('../dist/llm/modelDoor.mjs');
  const { runStepsForTest: runSteps } = await import('../dist/services/automationRun.mjs');
  const before = process.env.WRITING_MODEL;
  process.env.WRITING_MODEL = 'claude-haiku-4-5-20251001';
  let n = 0;
  registerAnthropicClient({ messages: { create: async () => ({ model: 'm', stop_reason: 'end_turn', usage: {},
    content: [{ type: 'text', text: `## Data and security\n\n- Answer that worked: EU hosting (run ${++n}).\n\n## Pricing\n\n- Answer that worked: one team first.` }] }) } }, { acceptsFeature: false });
  try {
    const db = memDb();
    const steps = [{ id: 'playbook', type: 'agent', config: { mode: 'write', prompt: 'Rewrite the page.', page: { key: 'pricing-faq', title: 'Pricing FAQ' } } }];
    const auto = { id: 'wf1', name: 'Objections', user_id: 'u1', steps };
    const ctx = { supabase: db, workspaceId: 'ws', entityId: null, writeAllInLoop: true, seedData: [{ id: 'r', step: 1, label: 'Objections', text: 'Data and security: 3 times' }] };
    await runSteps(auto, null, { stage: 'scheduled', ctx });
    await runSteps(auto, null, { stage: 'scheduled', ctx });
    const docs = db.tables.documents;
    const live = docs.filter(d => d.status === 'live');
    assert.equal(live.length, 1, 'one page');
    assert.equal(live[0].title, 'Pricing FAQ');
    assert.equal(live[0].version, 2);
    assert.deepEqual(live[0].sections.map(s => s.label), ['Data and security', 'Pricing'], 'one section per objection');
    assert.match(live[0].body_md, /run 2/);
    assert.match(docs.find(d => d.status === 'superseded').body_md, /run 1/);
  } finally {
    if (before === undefined) delete process.env.WRITING_MODEL; else process.env.WRITING_MODEL = before;
    registerAnthropicClient(null);
  }
});

// ── One handbook (GET-1384): the old Intelligence objection file folds into the page ──────────

const OLD_FILE = '# Objection playbook\n\n_What buyers push back on, the answers given and what moved the deal. Updated from every objection raised. Every update is a version with what changed._\n\n## Price per seat\n\n- Brindle, Atlas: 2 accounts. Answer that worked: start with one team.\n\n## Data residency\n\n- Harborline. Answer that worked: EU hosting in Frankfurt.\n';
const legacy = (extra = {}) => ({
  workspace_living_files: [{ workspace_id: 'ws', key: 'objections', file_id: 'f-old', enabled: true, doc: null }],
  workspace_context_files: [{ id: 'f-old', workspace_id: 'ws', title: 'Objection playbook', kind: 'reference', body: OLD_FILE, visibility: 'workspace', created_by: 'u1', updated_at: '2026-10-01' },
    { id: 'f-other', workspace_id: 'ws', title: 'Pricing sheet', kind: 'reference', body: 'Prices.', visibility: 'workspace', created_by: 'u1', updated_at: '2026-10-02' }],
  ...extra,
});

test('the old file reads as page sections: title, about line and placeholder dropped', async () => {
  const { legacyPlaybookSections } = await import('../dist/services/objections.mjs');
  assert.deepEqual(legacyPlaybookSections(OLD_FILE).map(s => s.label), ['Price per seat', 'Data residency']);
  assert.match(legacyPlaybookSections(OLD_FILE)[1].body, /EU hosting in Frankfurt/);
  assert.deepEqual(legacyPlaybookSections('# Objection playbook\n\n_About._\n\n_No objections read yet._\n'), [], 'a file that never read anything seeds nothing');
  assert.deepEqual(legacyPlaybookSections(null), []);
});

test('a workspace with the old file and no page gets the page seeded from it, once; the old row stays, switched off', async () => {
  const { ensureObjectionPlaybookPage } = await import('../dist/services/objections.mjs');
  const db = memDb(legacy());
  const page = await ensureObjectionPlaybookPage(db, 'ws');
  assert.equal(page.title, 'Objection playbook');
  assert.deepEqual(page.sections.map(s => s.label), ['Price per seat', 'Data residency']);
  const docs = db.tables.documents;
  assert.equal(docs.length, 1);
  assert.equal(docs[0].series, 'page:objection-playbook');
  assert.equal(db.tables.workspace_living_files[0].enabled, false, 'the old file stops updating');
  assert.equal(db.tables.workspace_context_files[0].body, OLD_FILE, 'the old text is kept');
  // Again: the same page, nothing new written.
  assert.equal((await ensureObjectionPlaybookPage(db, 'ws')).id, page.id);
  assert.equal(db.tables.documents.length, 1);
});

test('the page is never seeded over: a live page wins, and a page someone removed does not come back', async () => {
  const { ensureObjectionPlaybookPage } = await import('../dist/services/objections.mjs');
  const live = memDb(legacy({ documents: [{ id: 'pg', workspace_id: 'ws', series: 'page:objection-playbook', status: 'live', title: 'Objection playbook', version: 3, sections: PAGE.sections }] }));
  assert.equal((await ensureObjectionPlaybookPage(live, 'ws')).id, 'pg');
  assert.equal(live.tables.documents.length, 1);
  assert.equal(live.tables.workspace_living_files[0].enabled, true, 'nothing touched when the page exists');
  const removed = memDb(legacy({ documents: [{ id: 'pg', workspace_id: 'ws', series: 'page:objection-playbook', status: 'superseded', title: 'Objection playbook', version: 1, sections: PAGE.sections }] }));
  assert.equal(await ensureObjectionPlaybookPage(removed, 'ws'), null);
  assert.equal(removed.tables.documents.length, 1);
  assert.equal(await ensureObjectionPlaybookPage(memDb(), 'ws'), null, 'neither file nor page: nothing');
});

test('briefs and agents read the objection handbook from the page, never the old file', async () => {
  const { readIntelligence } = await import('../dist/context/intelligence.mjs');
  // A page and the old file: the page is what is read.
  const both = memDb(legacy({ documents: [{ id: 'pg', workspace_id: 'ws', series: 'page:objection-playbook', status: 'live', title: 'Objection playbook', version: 3, sections: PAGE.sections }] }));
  const out = await readIntelligence(both, 'ws', { purpose: 'agent', budget: 6000 });
  assert.match(out.text, /### Objection playbook — Data and security/);
  assert.match(out.text, /EU hosting in Frankfurt, then the SOC 2 report\. Proven\. \[objections:h[0-9a-f]{8}\]/);
  assert.doesNotMatch(out.text, /Price per seat/, 'the old file is not read');
  assert.ok(out.used.every(u => u.key === 'objections'));
  // Only the old file: read from it, read only (GET-1409: no page is written any more).
  const old = memDb(legacy());
  const seeded = await readIntelligence(old, 'ws', { purpose: 'agent', budget: 6000 });
  assert.match(seeded.text, /### Objection playbook — Price per seat/);
  assert.equal((old.tables.documents ?? []).length, 0, 'no page written');
});

test('the coaching memory step reads the old file through the GTM Brain: imported once, no page written', async () => {
  const db = memDb(legacy());
  const m = await readMemory(db, 'ws', memorySpec({ pages: ['objection-playbook'] }), {});
  assert.match(m.primer, /The GTM Brain's Objections \(2\)/);
  assert.match(m.primer, /EU hosting in Frankfurt/);
  assert.equal((db.tables.documents ?? []).length, 0, 'no page written');
  assert.equal(db.tables.workspace_context_files.filter(f => String(f.path ?? '').startsWith('brain/objections/')).length, 2, 'one file per objection (GET-1410)');
});

test('likely objections take their answers from the old file, read only', async () => {
  const { likelyObjections } = await import('../dist/services/objections.mjs');
  const db = memDb(legacy({
    companies: [{ id: 'c-harbor', workspace_id: 'ws', name: 'Harborline' }], contacts: [],
    claims: [claim('k1', 'c-harbor', '2026-10-02T10:00:00Z', 'Data residency', 'Our data cannot leave the EU.')],
  }));
  const lo = await likelyObjections(db, 'ws', { accountId: 'c-harbor', now: Date.parse('2026-10-20T00:00:00Z') });
  assert.match(lo.own[0].answer, /EU hosting in Frankfurt/);
});

test('the old file is not listed in the Wiki nor read by agents as a separate Objection playbook', async () => {
  const { readableContextFiles } = await import('../dist/context/library.mjs');
  const db = memDb(legacy());
  const files = await readableContextFiles(db, 'ws', { userId: 'u1', admin: true });
  assert.deepEqual(files.map(f => f.id), ['f-other']);
  const none = await readableContextFiles(memDb({ workspace_context_files: legacy().workspace_context_files }), 'ws', { userId: 'u1', admin: true });
  assert.equal(none.length, 2, 'without the old row nothing is hidden');
});

// ── Buyer objections only, one set (GET-1386) ────────────────────────────────
// A live test counted 11 objections where 4 were a buyer's: a co-founder call about the equity split,
// a partner's view of a product name. And the memory step said 2 while Pulse showed 4: the memory step
// read only facts filed as objections, Pulse grouped pushback filed under other categories too.

const ago = (d) => new Date(Date.now() - d * 86_400_000).toISOString();
const said = (id, entity, { category = 'objection', content, quote = null, said = ago(5), meta = {} }) => ({ id, workspace_id: 'ws', entity_id: entity,
  property: `note.${id}`, invalid_at: null, valid_from: said, computed_at: said,
  value: { category, label: content, content, metadata: { quote, source_ref: `source://granola/${id}`, source_title: `Call ${id}`, ...meta } } });
const conv = (id, relationship, call_type) => ({ workspace_id: 'ws', ref: `source://granola/${id}`, relationship, call_type });
const point = (id, topic, ids) => ({ id, workspace_id: 'ws', status: 'current', scope_entity_id: null, topic_id: topic, text: id, source_claim_ids: ids, tags: ['objection'] });

function buyerWorld() {
  return memDb({
    companies: [
      { id: 'c-harbor', workspace_id: 'ws', name: 'Harborline' }, { id: 'c-fern', workspace_id: 'ws', name: 'Fernpoint' },
      { id: 'c-partner', workspace_id: 'ws', name: 'Lumen Partners' }, { id: 'c-old', workspace_id: 'ws', name: 'Oldfield' },
    ],
    contacts: [{ id: 'p-cofounder', workspace_id: 'ws', company_id: null }, { id: 'p-mate', workspace_id: 'ws', company_id: null }],
    claims: [
      // A prospect, filed as an objection on a sale.
      said('k1', 'c-harbor', { content: 'Data must stay in the EU', quote: 'Our data cannot leave the EU.', meta: { frame_type: 'sale', speaker: 'Mara Lind' } }),
      // A customer's pushback filed as a risk: only Pulse calls it an objection. It counts.
      said('k2', 'c-fern', { category: 'risk_signal', content: 'Renewal price too high', quote: 'This is a lot more than last year.', meta: { frame_type: 'customer' } }),
      // A co-founder call: the equity split, filed plain. Pulse tagged it objection. Never counts.
      said('k3', 'p-cofounder', { category: 'general', content: 'Disagrees with the equity split', meta: { frame_type: 'internal' } }),
      // A partner's view of a product name, filed as an objection by the old reader: the call says partner.
      said('k4', 'c-partner', { content: 'Does not like the product name' }),
      // A teammate (is_internal) filed as an objection, no call on file.
      said('k5', 'p-mate', { content: 'Ignores cold emails' }),
      // An older objection with nothing on file about the call: the reader filed it as one, so it counts.
      said('k6', 'c-old', { content: 'Needs SSO', quote: 'We cannot roll anything out without SSO.' }),
      { id: 'i1', workspace_id: 'ws', entity_id: 'p-mate', property: 'is_internal', invalid_at: null, value: true },
    ],
    conversations: [conv('k1', 'prospect', 'sale'), conv('k2', 'customer', 'customer'), conv('k3', 'teammate', 'internal'), conv('k4', 'partner', null)],
    call_relationships: [],
    memory_beliefs: [point('b1', 't-data', ['k1']), point('b2', 't-price', ['k2']), point('b3', 't-equity', ['k3']), point('b4', 't-name', ['k4', 'k5'])],
    memory_topics: [{ id: 't-data', workspace_id: 'ws', name: 'Data and security' }, { id: 't-price', workspace_id: 'ws', name: 'Pricing' },
      { id: 't-equity', workspace_id: 'ws', name: 'Equity' }, { id: 't-name', workspace_id: 'ws', name: 'Product name' }],
  });
}

test('who said it decides: a prospect or customer is a buyer; our side, a teammate, an internal or partner call never', () => {
  assert.equal(buyerVerdict({ frame_type: 'sale' }), true);
  assert.equal(buyerVerdict({ frame_type: 'internal' }), false);
  assert.equal(buyerVerdict({ frame_type: 'partner_planning' }), false);
  assert.equal(buyerVerdict({ frame_type: 'sale', side: 'ours' }), false);
  assert.equal(buyerVerdict({ entity_id: 'x' }, { teammates: new Set(['x']) }), false);
  assert.equal(buyerVerdict({ entity_id: 'x' }, { network: new Set(['x']) }), false);
  assert.equal(buyerVerdict({}, { conv: { relationship: 'partner' } }), false);
  assert.equal(buyerVerdict({}, { conv: { relationship: 'customer' } }), true);
  // The speaker's own relationship on the call beats the call's.
  assert.equal(buyerVerdict({ voiced_by: 'p2' }, { call: { group_key: 'prospect', contact_ids: ['p1', 'p2'], people: ['prospect', 'investor'] } }), false);
  assert.equal(buyerVerdict({}), null);
  // Nothing known: filed as an objection counts, a Pulse tag alone does not.
  assert.equal(isBuyerObjection({ filed_as_objection: true }), true);
  assert.equal(isBuyerObjection({ filed_as_objection: false }), false);
});

test('the dashboard, the memory step and the brief read one buyer-objection set, and Pulse agrees', async () => {
  const db = buyerWorld();
  const { facts } = await loadBuyerObjections(db, 'ws', { from: ago(92) });
  assert.deepEqual(facts.map(f => f.id).sort(), ['k1', 'k2', 'k6']);

  const board = await objectionsBoard(db, 'ws', { since: 'quarter' });
  assert.equal(board.totals.said, 3);
  assert.deepEqual(board.objections.map(o => o.objection).sort(), ['Data and security', 'Other', 'Pricing']);
  assert.ok(!JSON.stringify(board).match(/equity|product name|cold emails/i));

  const m = await readMemory(db, 'ws', memorySpec({ objections: { since: 'quarter' } }), {});
  assert.equal(m.counts.objections, board.totals.said);
  assert.doesNotMatch(m.primer, /Equity|Product name/);

  // Pulse's objection points by default: the ones a buyer backs, and each backed by a fact on the board.
  const pts = await buyerObjectionPointIds(db, 'ws');
  assert.deepEqual([...pts].sort(), ['b1', 'b2']);
  const onBoard = new Set(facts.map(f => f.id));
  const beliefs = db.tables.memory_beliefs;
  for (const id of pts) assert.ok(beliefs.find(b => b.id === id).source_claim_ids.some(k => onBoard.has(k)), id);

  // The brief: a customer's pushback filed as a risk is there; a partner account has none.
  const fern = await likelyObjections(db, 'ws', { accountId: 'c-fern', page: null });
  assert.equal(fern.own[0].objection, 'Pricing');
  assert.equal(await likelyObjections(db, 'ws', { accountId: 'c-partner', page: null }), null);
});

test('Pulse tags a point objection only when a buyer could have said it', () => {
  assert.match(PULSE_TAGS.find(t => t.key === 'objection').rule, /buyer \(a prospect or a customer\).*Never our own team/);
  const internal = [{ metadata: { frame_type: 'internal' } }], ours = [{ metadata: { frame_type: 'sale', side: 'ours' } }];
  assert.deepEqual(guardTags(['objection', 'pricing'], internal), ['pricing']);
  assert.deepEqual(guardTags(['objection'], ours), []);
  assert.deepEqual(guardTags(['objection'], [...internal, { metadata: { frame_type: 'sale' } }]), ['objection']);
  // Nothing known about the facts: the tag stays; the readers check the call's relationship.
  assert.equal(buyerMayObject([{ metadata: {} }]), true);
  assert.deepEqual(guardTags(['decision'], internal), ['decision']);
});

// ── Pages open like skills; Created by (GET-1386) ────────────────────────────

test('a report opens in the report view, every other page in Pages\' side panel', async () => {
  const { isReportDocument, documentPath } = await import('../dist/db/documents.js');
  assert.equal(isReportDocument({ kind: 'report' }), true);
  assert.equal(isReportDocument({ kind: 'report', series: 'page:objection-playbook' }), false);
  assert.equal(isReportDocument({ kind: 'report', series: 'win_loss' }), true);
  assert.equal(isReportDocument({ kind: 'account_summary', subject_entity_id: null }), true);
  assert.equal(isReportDocument({ kind: 'brief', subject_entity_id: 'e1' }), false);
  // A page a person's agent saved stays a page, whatever kind it picked (2026-11-17).
  assert.equal(isReportDocument({ kind: 'report', written_by: 'plugin' }), false);
  assert.equal(isReportDocument({ kind: 'report', written_by: 'web_agent' }), false);
  assert.equal(isReportDocument({ kind: 'report', series: 'win_loss', written_by: 'plugin' }), true);
  assert.equal(isReportDocument({ kind: 'report', written_by: 'automation' }), true);
  assert.equal(documentPath({ id: 'w1', kind: 'report', series: 'win_loss' }), '/artifacts/pages/w1');
  assert.equal(documentPath({ id: 'p1', kind: 'report', series: 'page:objection-playbook' }), '/artifacts?tab=pages&page=p1');
});

test('editing a page as Markdown saves the next version in place and keeps the old text', async () => {
  const { reviseDocumentMarkdown } = await import('../dist/db/documents.js');
  const db = memDb({ documents: [{ id: 'pg', workspace_id: 'ws', kind: 'report', series: 'page:objection-playbook', status: 'live', title: 'Objection playbook', version: 2,
    sections: [{ label: 'Pricing', body: 'Answer: start with one team.' }], body_md: '## Pricing\n\nAnswer: start with one team.', content_hash: 'x', created_at: '2026-11-01' }] });
  const out = await reviseDocumentMarkdown(db, 'ws', 'pg', '## Pricing\n\nAnswer: start with one team for a quarter.\n\n## Security\n\nAnswer: EU hosting.');
  assert.equal(out.version, 3);
  const rows = db.tables.documents;
  assert.equal(rows.find(r => r.id === 'pg').sections.length, 2);
  const old = rows.find(r => r.status === 'superseded');
  assert.equal(old.version, 2);
  assert.match(old.body_md, /start with one team\./);
  assert.equal(rows.find(r => r.id === 'pg').supersedes_id, old.id);
  // A report built from blocks is not edited as text.
  const rep = memDb({ documents: [{ id: 'r', workspace_id: 'ws', kind: 'report', status: 'live', title: 'Pipeline', version: 1, sections: [{ label: 'Numbers', blocks: [{ type: 'metrics', items: [] }] }] }] });
  await assert.rejects(reviseDocumentMarkdown(rep, 'ws', 'r', '## x\n\ny'), /section_has_blocks/);
});

test('a page a workflow wrote is its owner\'s; an author on file is never replaced', async () => {
  const { claimDocumentAuthor } = await import('../dist/db/documents.js');
  const db = memDb({ documents: [{ id: 'a', workspace_id: 'ws', author_user_id: null }, { id: 'b', workspace_id: 'ws', author_user_id: 'u-first' }] });
  await claimDocumentAuthor(db, 'ws', 'a', 'u-owner');
  await claimDocumentAuthor(db, 'ws', 'b', 'u-owner');
  assert.equal(db.tables.documents.find(r => r.id === 'a').author_user_id, 'u-owner');
  assert.equal(db.tables.documents.find(r => r.id === 'b').author_user_id, 'u-first');
});
