// The reader names each fact's theme while it reads (GET-1845). A theme is a concept across categories:
// a pain and an objection about one problem share it, and each fact keeps its category on its link.
// Covered: the Sort prompt's contract (the catalog with definitions, the field parsed, a missing field
// tolerated), the filing (an existing theme by id, a new name, a near-duplicate name, a ref of the
// wrong kind refused, the live hook leaving a reader-themed fact alone), the backfill (carry over the
// per-category themes on file, the catalog, the assignment, the consolidation that never folds a broad
// theme into a narrow one), stability, rebuild, the counts per category, and the concept migration's
// shape against schema.sql. No embeddings anywhere: themes form without them. Invented world only.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/readerThemes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { memDb } from './helpers/memDb.mjs';
import { buildSortPrompt } from '../dist/engineV2/prompts.mjs';
import { sortPass } from '../dist/engineV2/run.mjs';
import { applySort } from '../dist/engineV2/check.mjs';
import { renderThemeList, parseThemeChoice, themeNameKey, cleanThemeName, singular, catalogList, choiceKey, THEME_LIST_CAP, COMPETITOR_LIST_CAP } from '../dist/engineV2/themeList.mjs';
import { fileConversation } from '../dist/engineV2/file.mjs';
import { themer, themeClaims, fileReaderThemes, themeList, themeCounts, themePage } from '../dist/themes/themes.mjs';
import {
  buildCatalogPrompt, parseCatalog, buildAssignPrompt, parseThemeAssignments, buildConsolidatePrompt, parseConsolidation, survivor,
  sampleFacts, orderFacts, backfillReaderThemes, themeFactsByReader, themeAboutUsByReader, consolidateThemes, stabilityCheck, rebuildPlan, CATALOG_SAMPLE, ASSIGN_BATCH,
} from '../dist/themes/catalog.mjs';

const WS = 'ws-1';
const theme = (id, category, name, fact_count = 1, extra = {}) => ({ id, workspace_id: WS, category, name, description: null, market_entity_id: null, centroid: null,
  fact_count, named_by: 'code', merged_into: null, created_at: `2026-0${(fact_count % 9) + 1}-01T00:00:00Z`, ...extra });
const fact = (id, entity, category, content, extra = {}) => ({
  id, workspace_id: WS, entity_id: entity, property: `note.${id}`, invalid_at: null, valid_from: extra.said ?? '2026-10-01T10:00:00Z', computed_at: '2026-10-01T10:00:00Z',
  embedding: null, value: { category, content, source: 'signal_extraction', metadata: { ...(extra.metadata ?? {}) } }, ...(extra.row ?? {}),
});
const link = (claim_id, category, theme_id, via = 'reader') => ({ workspace_id: WS, claim_id, category, theme_id, via, similarity: null });
const worksAt = (person, company) => ({ id: `r-${person}`, workspace_id: WS, from_entity_id: person, to_entity_id: company, type: 'works_at', valid_to: null });
const PEOPLE = [worksAt('p-dana', 'co-harborline'), worksAt('p-ola', 'co-harborline'), worksAt('p-mika', 'co-fernpoint'), worksAt('p-rhea', 'co-pearl')];

const ON_FILE = () => [
  theme('th-setup', 'concept', 'Setup takes longer than promised', 9, { description: 'Time from signed to live drags; not handoff gaps.' }),
  theme('th-seat', 'objection', 'Per-seat price too high', 6),
  theme('th-lumen', 'competitor', 'Lumen Ledger', 3, { market_entity_id: 'me-lumen' }),
  theme('th-old', 'pain', 'An old theme', 2, { merged_into: 'th-setup' }),
];

function world(claims = [], extra = {}) {
  return memDb({ claims, fact_themes: ON_FILE(), claim_themes: [], memory_beliefs: [], market_entities: [], relationships: PEOPLE, ...extra });
}

// ---- the catalog the reader sees, and the prompt contract ----

test('renderThemeList: concepts most used first with their definition, then competitors; short refs; capped', () => {
  const { text, refOf } = renderThemeList(ON_FILE());
  assert.deepEqual(text.split('\n'), [
    't1 Setup takes longer than promised: Time from signed to live drags; not handoff gaps.',
    't2 Per-seat price too high',
    't3 [competitor] Lumen Ledger',
  ]);
  assert.equal(refOf.get('t1').id, 'th-setup');
  const many = Array.from({ length: 150 }, (_, n) => theme(`t-${n}`, n % 2 ? 'pain' : 'concept', `Theme ${n}`, n));
  assert.equal(THEME_LIST_CAP, 120);
  assert.equal(renderThemeList(many).refOf.size, 120, 'one cap across every category');
  assert.equal(renderThemeList(many).refOf.get('t1').id, 't-149', 'the most used first');
  assert.equal(renderThemeList(many, { cap: 5 }).refOf.size, 5);
  assert.ok(COMPETITOR_LIST_CAP > 0);
  // Two rows with names that mean the same show once (the most used).
  assert.deepEqual(catalogList([theme('a', 'pain', 'The slow setup', 1), theme('b', 'objection', 'Slow setups', 4)]).map(t => t.id), ['b']);
});

test('buildSortPrompt: the catalog and the theme field when themes are given, nothing about themes when not', () => {
  const { text } = renderThemeList(ON_FILE());
  const withThemes = buildSortPrompt({ ourCompany: 'Harborline', whatWeSell: 'Lumen dashboards', items: 'i1 Setup was slow', themes: text }).system;
  assert.match(withThemes, /THEMES/);
  assert.match(withThemes, /CATALOG\n/);
  assert.match(withThemes, /t1 Setup takes longer than promised: Time from signed to live drags/);
  assert.match(withThemes, /whatever the fact's kind/);
  assert.match(withThemes, /"theme": "t3" \| "new:\.\.\."/);
  const empty = buildSortPrompt({ ourCompany: 'Harborline', whatWeSell: '', items: 'i1 x', themes: '' }).system;
  assert.match(empty, /THEMES[\s\S]*\(none yet\)/);
  const without = buildSortPrompt({ ourCompany: 'Harborline', whatWeSell: '', items: 'i1 x' }).system;
  assert.doesNotMatch(without, /THEMES|"theme"/);
});

test('parseThemeChoice: a ref on the list, a new name, a bare name; an unknown ref or nothing is null', () => {
  const { refOf } = renderThemeList(ON_FILE());
  assert.deepEqual(parseThemeChoice('t1', refOf), { id: 'th-setup', name: 'Setup takes longer than promised', category: 'concept' });
  assert.deepEqual(parseThemeChoice('T3', refOf), { id: 'th-lumen', name: 'Lumen Ledger', category: 'competitor' });
  assert.deepEqual(parseThemeChoice('new:reports nobody reads.', refOf), { name: 'Reports nobody reads' });
  assert.deepEqual(parseThemeChoice('Reports nobody reads', refOf), { name: 'Reports nobody reads' });
  assert.equal(parseThemeChoice('t99', refOf), null);
  for (const x of [null, undefined, '', 'null', 'none', 'new:', 'new: the']) assert.equal(parseThemeChoice(x, refOf), null, String(x));
  // A catalog entry not filed yet carries its definition.
  const pending = renderThemeList([{ name: 'Slow onboarding', description: 'Signed to live drags.', category: 'concept', fact_count: 0 }]);
  assert.deepEqual(parseThemeChoice('t1', pending.refOf), { definition: 'Signed to live drags.', name: 'Slow onboarding', category: 'concept' });
  assert.equal(choiceKey({ id: 'x' }), 'id:x');
  assert.equal(choiceKey({ name: 'The slow onboarding' }), choiceKey({ name: 'slow onboarding' }));
});

test('themeNameKey: case, punctuation, stopwords and plural endings fold; meaning words stay', () => {
  assert.equal(themeNameKey('Setup takes longer than promised.'), themeNameKey('setup take longer promised'));
  assert.equal(themeNameKey('Reports nobody reads'), themeNameKey('The report nobody read'));
  assert.equal(themeNameKey('Policies are unclear'), themeNameKey('policy unclear'));
  assert.notEqual(themeNameKey('Setup is slow'), themeNameKey('Setup call was moved'));
  assert.equal(singular('boxes'), 'box');
  assert.equal(singular('access'), 'access');
  assert.equal(cleanThemeName('new:"slow setup"'), 'Slow setup');
});

test('Sort: the theme is resolved against the catalog; a missing field files fine without one; an unknown ref is dropped', async () => {
  const items = [
    { id: 'i1', kind: 'learned', about: 'p1', speaker: 'p1', fact: 'Setup took three weeks' },
    { id: 'i2', kind: 'learned', about: 'p1', speaker: 'p1', fact: 'Reports go unread' },
    { id: 'i3', kind: 'learned', about: 'p1', speaker: 'p1', fact: 'Runs on a shared inbox' },
    { id: 'i4', kind: 'learned', about: 'p1', speaker: 'p1', fact: 'Price per seat is steep' },
  ];
  let system = '';
  const ask = async (_pass, _model, sys) => {
    system = sys;
    return { parsed: [
      { id: 'i1', section: 'pains', signal: { type: 'pain' }, tag: 'setup', theme: 't1' },
      { id: 'i2', section: 'product', signal: null, tag: 'reports', theme: 'new:Reports nobody reads' },
      { id: 'i3', section: 'situation', signal: null, tag: 'inbox' },
      { id: 'i4', section: 'risks', signal: { type: 'objection' }, tag: 'price', theme: 't42' },
    ] };
  };
  const roster = [{ ref: 'p1', name: 'Dana Reyes', side: 'them' }];
  const { items: sorted } = await sortPass({ ask, model: 'm', items, roster, frame: { type: 'sale' }, ourCompany: 'Harborline', whatWeSell: 'x', themes: ON_FILE() });
  assert.match(system, /t1 Setup takes longer than promised/);
  assert.deepEqual(sorted[0].theme, { id: 'th-setup', name: 'Setup takes longer than promised', category: 'concept' });
  assert.deepEqual(sorted[1].theme, { name: 'Reports nobody reads' });
  assert.equal('theme' in sorted[2], false);
  assert.equal('theme' in sorted[3], false, 'a ref not on the list is no theme');
  for (const i of sorted) assert.equal('theme_raw' in i, false);

  // An older model (trained without themes) answers no theme at all: every item still sorts.
  const old = async () => ({ parsed: [{ id: 'i1', section: 'pains', signal: { type: 'pain' }, tag: 'setup' }] });
  const r = await sortPass({ ask: old, model: 'm', items: items.slice(0, 1), roster, frame: { type: 'sale' }, ourCompany: 'H', whatWeSell: '', themes: [] });
  assert.equal(r.items[0].section, 'pains');
  assert.equal('theme' in r.items[0], false);
  assert.equal(applySort(items.slice(0, 1), [{ id: 'i1', section: 'pains', theme: 't1' }])[0].theme_raw, 't1', 'applySort keeps the raw answer for sortPass to resolve');
  const none = await sortPass({ ask, model: 'm', items, roster, frame: { type: 'sale' }, ourCompany: 'H', whatWeSell: '' });
  assert.ok(none.items.every(i => !('theme' in i) && !('theme_raw' in i)));
});

// ---- filing ----

test('filing: an existing theme by id, a new name, a near-duplicate name joins the theme it copies, an invalid id is ignored', async () => {
  const db = world([
    fact('c1', 'p-dana', 'pain', 'Setup took three weeks.'),
    fact('c2', 'p-mika', 'pain', 'Reports go unread by the managers.'),
    fact('c3', 'p-ola', 'pain', 'Getting going took far longer than the rep said.'),
    fact('c4', 'p-dana', 'objection', 'The seat price is steep.'),
    fact('c5', 'p-dana', 'status_quo', 'Leads live in a shared inbox.'),
  ]);
  const r = await fileReaderThemes(db, WS, new Map([
    ['c1', { id: 'th-setup' }],
    ['c2', { name: 'Reports nobody reads' }],
    ['c3', { name: 'Setups take longer than promised.' }],
    ['c4', { id: 'th-gone' }],
    ['c5', { name: 'Shared inbox' }],
  ]));
  const links = Object.fromEntries(db.tables.claim_themes.map(l => [l.claim_id, l]));
  assert.equal(links.c1.theme_id, 'th-setup');
  assert.equal(links.c1.via, 'reader');
  assert.equal(links.c3.theme_id, 'th-setup', 'a near-duplicate name reuses the theme on file');
  const made = db.tables.fact_themes.find(t => t.name === 'Reports nobody reads');
  assert.ok(made, 'a new name starts a theme');
  assert.equal(made.category, 'concept');
  assert.equal(made.named_by, 'model');
  assert.equal(links.c2.theme_id, made.id);
  assert.equal(links.c2.category, 'pain', 'the fact keeps its category on its link');
  assert.equal(links.c4, undefined, 'an id that is no live theme is ignored');
  assert.equal(links.c5, undefined, 'a fact outside the themed categories gets no theme');
  assert.equal(r.reader, 3);
  assert.equal(r.reader_invalid, 1);
  assert.equal(db.tables.fact_themes.find(t => t.id === 'th-setup').fact_count, 11);

  // The live hook runs next: it leaves the reader's facts alone and links nothing twice.
  const before = db.tables.claim_themes.length;
  const hook = await themeClaims(db, WS, ['c1', 'c2', 'c3', 'c4', 'c5']);
  assert.equal(hook.already, 3);
  assert.equal(hook.no_embedding, 1, 'c4 has no reader theme and no embedding: left unthemed, never guessed');
  assert.equal(db.tables.claim_themes.length, before);
});

test('filing: a pain, an objection and an ask about one problem share one concept, each keeping its category', async () => {
  const db = world([
    fact('c1', 'p-dana', 'pain', 'Setup took three weeks.'),
    fact('c2', 'p-mika', 'objection', 'Worried setup will take a quarter.'),
    fact('c3', 'p-rhea', 'requirement', 'Wants to be live within a week.'),
    fact('c4', 'p-ola', 'risk_signal', 'Setup is dragging again.'),
  ]);
  // th-seat is an old per-category row (objection): it reads as a concept too.
  await fileReaderThemes(db, WS, new Map([['c1', { id: 'th-setup' }], ['c2', { id: 'th-setup' }], ['c3', { id: 'th-setup', name: 'Setup takes longer than promised' }],
    ['c4', { name: 'Setup takes longer than promised' }]]));
  const links = db.tables.claim_themes;
  assert.deepEqual(links.map(l => [l.claim_id, l.category, l.theme_id]).sort(), [
    ['c1', 'pain', 'th-setup'], ['c2', 'objection', 'th-setup'], ['c3', 'requirement', 'th-setup'], ['c4', 'risk_signal', 'th-setup'],
  ]);
  assert.equal(db.tables.fact_themes.length, ON_FILE().length, 'no theme per category');
  const counts = await themeCounts(db, WS);
  const setup = counts.find(t => t.id === 'th-setup');
  assert.equal(setup.facts, 4);
  assert.equal(setup.accounts, 3, 'Dana and Ola are both at Harborline');
  assert.equal(setup.kind, 'concept');
  assert.deepEqual(setup.by_category, { objection: 1, pain: 1, requirement: 1, risk_signal: 1 });
  const objections = await themeCounts(db, WS, { category: 'objection' });
  assert.deepEqual(objections.map(t => [t.id, t.facts, t.by_category]), [['th-setup', 1, { objection: 1 }]]);
  const page = await themePage(db, WS, 'th-setup');
  assert.deepEqual(page.by_category, { objection: 1, pain: 1, requirement: 1, risk_signal: 1 });
  assert.ok(page.facts.every(f => f.category));
});

test('filing: a fact under its category and a Pulse tag is in one concept, counted once', async () => {
  const db = world([fact('c1', 'p-dana', 'pain', 'Setup took three weeks.', { row: { embedding: JSON.stringify([1, 0]) } })]);
  await fileReaderThemes(db, WS, new Map([['c1', { id: 'th-setup' }]]));
  db.tables.memory_beliefs.push({ workspace_id: WS, entity_id: 'p-dana', status: 'active', metadata: { tags: ['friction'] }, source_claim_ids: ['c1'] });
  await themer(db, WS, { claimTags: new Map([['c1', ['friction']]]) }).add(['c1']);
  assert.deepEqual(db.tables.claim_themes.map(l => [l.category, l.theme_id]).sort(), [['friction', 'th-setup'], ['pain', 'th-setup']]);
  assert.equal(db.tables.fact_themes.find(t => t.id === 'th-setup').fact_count, 10, 'one more fact, not two');
});

test('filing: a competitor ref for a pain is refused; a concept ref for a competitor is too', async () => {
  const db = world([
    fact('c1', 'p-dana', 'pain', 'The ledger tool is clunky.'),
    fact('c2', 'p-ola', 'competitor', 'Looked at something cheaper.', { metadata: { entity: 'our current tool' } }),
  ]);
  const r = await fileReaderThemes(db, WS, new Map([['c1', { id: 'th-lumen', name: 'Lumen Ledger', category: 'competitor' }], ['c2', { id: 'th-setup', category: 'concept' }]]));
  assert.equal(db.tables.claim_themes.length, 0);
  assert.equal(r.reader_invalid, 2);
  assert.ok(!db.tables.fact_themes.some(t => t.category === 'concept' && t.name === 'Lumen Ledger'));
});

test('filing: a vague competitor goes to the competitor the reader recognised', async () => {
  const db = world([
    fact('c1', 'p-dana', 'competitor', 'May switch on the notes module in their finance suite instead.', { metadata: { entity: 'notes module' } }),
    fact('c2', 'p-ola', 'competitor', 'Looked at something cheaper.', { metadata: { entity: 'our current tool' } }),
  ]);
  await fileReaderThemes(db, WS, new Map([['c1', { id: 'th-lumen' }], ['c2', { id: 'th-lumen' }]]));
  assert.deepEqual(db.tables.claim_themes.map(l => [l.claim_id, l.theme_id, l.via]).sort(), [['c1', 'th-lumen', 'reader'], ['c2', 'th-lumen', 'reader']]);
});

test('fileConversation: the reader\'s theme is linked when the fact is filed', async () => {
  const db = memDb({
    workspace_members: [{ workspace_id: WS, user_id: 'u-theo', users: { name: 'Theo Lind', email: 'theo@harborline.example' } }],
    companies: [{ id: 'co-fernpoint', workspace_id: WS, name: 'Fernpoint', domain: 'fernpoint.example' }],
    contacts: [{ id: 'p-mara', workspace_id: WS, first_name: 'Mara', last_name: 'Fenwick', email: 'mara@fernpoint.example', company: 'Fernpoint', company_id: 'co-fernpoint' }],
    call_relationships: [{ workspace_id: WS, source_ref: 'source://fellow/call-9', contact_ids: ['p-mara'], group_key: null, people: [] }],
    workspaces: [{ id: WS, share_business_memory: true, partner_calls_business: false }],
    claims: [], observations: [], entities: [{ id: 'p-mara', workspace_id: WS, type: 'person' }],
    fact_themes: ON_FILE(), claim_themes: [], relationships: [], memory_beliefs: [], market_entities: [],
  });
  db.rpc = async () => ({ data: null, error: null });
  const { claimIds, counts } = await fileConversation(db, WS, {
    source_ref: 'source://fellow/call-9', occurred_at: '2026-11-02T10:00:00Z', title: 'Fernpoint review',
    output: {
      roster: [{ ref: 'p1', name: 'Mara Fenwick', side: 'them' }, { ref: 'u1', name: 'Theo Lind', side: 'us' }],
      frame: { type: 'customer', same_side: ['u1'], other_side: ['p1'], discussed: [] },
      items: [
        { id: 'i1', kind: 'learned', about: 'p1', speaker: 'p1', fact: 'Setup took three weeks', section: 'pains', signal: { type: 'pain' }, tag: 'setup', theme: { id: 'th-setup', name: 'Setup takes longer than promised', category: 'concept' } },
        { id: 'i2', kind: 'learned', about: 'p1', speaker: 'p1', fact: 'Runs on a shared inbox', section: 'situation', signal: null, tag: 'inbox' },
      ],
    },
  }, { label: 'test' });
  assert.equal(claimIds.length, 2);
  assert.equal(counts.themed, 1);
  const l = db.tables.claim_themes.find(x => x.theme_id === 'th-setup');
  assert.ok(l, 'the fact is in the theme the reader named');
  assert.equal(l.via, 'reader');
  assert.equal(l.category, 'pain');
});

test('tidy: concepts whose names mean the same merge across their old categories, no embedding needed', async () => {
  const db = world();
  db.tables.fact_themes.push(theme('th-dup', 'risk_signal', 'Setups take longer than promised', 2));
  const merges = await themer(db, WS).tidy('concept');
  assert.deepEqual(merges.map(m => [m.from, m.into, m.by]), [['th-dup', 'th-setup', 'name']]);
  assert.equal(db.tables.fact_themes.find(x => x.id === 'th-dup').merged_into, 'th-setup');
  assert.deepEqual(await themer(db, WS).tidy('competitor'), [], 'competitors never merge by name here');
});

test('themeList: live concepts most used first, then competitors, never a merged one', async () => {
  const list = await themeList(world(), WS);
  assert.deepEqual(list.map(t => t.id), ['th-setup', 'th-seat', 'th-lumen']);
});

// ---- the prompts ----

test('every theme prompt carries the same rule: a concept across kinds, a listed theme first, the problem not the detail', () => {
  const sort = buildSortPrompt({ ourCompany: 'Harborline', whatWeSell: '', items: 'i1 x', themes: '' }).system;
  const facts = [{ id: 'f', cat: 'pain', text: 'x' }];
  const catalog = buildCatalogPrompt({ facts, seeds: [] });
  const assign = buildAssignPrompt({ catalog: '', facts });
  const merge = buildConsolidatePrompt({ themes: [{ name: 'A', fact_count: 1 }, { name: 'B', fact_count: 2 }] });
  for (const p of [sort, catalog, assign, merge]) {
    assert.match(p, /broad, recurring issue a manager would count/);
    assert.match(p, /whatever kind of\s+fact says it/);
    assert.match(p, /about 25 to 60 themes/);
    assert.match(p, /Prefer a listed theme whenever the fact is a case of it: read its definition/);
    assert.match(p, /naming the problem, not\s+the detail/);
    assert.match(p, /2 to 5 plain words/);
  }
  assert.match(merge, /A narrower cause or case of a broad theme is NOT the same theme/);
  assert.match(merge, /never fold a broad theme into a narrow one/);
  assert.match(merge, /"keep"/);
});

test('buildCatalogPrompt / parseCatalog: facts with their kind and the seeds in; names with definitions out, one per name', () => {
  const p = buildCatalogPrompt({ facts: [{ cat: 'objection', text: 'Worried setup will take a quarter.' }, { cat: 'competitor', text: 'Weighing Lumen Ledger.', entity: 'Lumen Ledger' }],
    seeds: [{ name: 'Slow onboarding', description: 'Signed to live drags.' }] });
  assert.match(p, /^1\. \[objection\] Worried setup will take a quarter\.$/m);
  assert.match(p, /\(named: Lumen Ledger\)/);
  assert.match(p, /ALREADY IN THE CATALOG\n- Slow onboarding: Signed to live drags\./);
  assert.match(p, /what belongs and what\s+does\s+not/);
  const got = parseCatalog('{"themes":[{"name":"slow onboarding","definition":"x"},{"name":"The slow onboarding"},{"name":"Spreadsheet exports missing","definition":"No export; not reporting."},{"name":""}]}');
  assert.deepEqual(got, [{ name: 'Slow onboarding', definition: 'x' }, { name: 'Spreadsheet exports missing', definition: 'No export; not reporting.' }]);
  assert.deepEqual(parseCatalog('nope'), []);
});

test('buildAssignPrompt / parseThemeAssignments: mixed kinds against the catalog; refs and names out', () => {
  const p = buildAssignPrompt({ catalog: 't1 Slow onboarding: Signed to live drags.', facts: [{ cat: 'pain', text: 'Setup took ages.' }, { cat: 'objection', text: 'Fears setup.' }] });
  assert.match(p, /CATALOG\nt1 Slow onboarding: Signed to live drags\./);
  assert.match(p, /^1\. \[pain\] Setup took ages\.$/m);
  assert.match(p, /^2\. \[objection\] Fears setup\.$/m);
  assert.match(p, /a pain and an objection about the same problem get the\s+same theme/);
  const m = parseThemeAssignments('Sure:\n{"themes":[{"n":1,"theme":"t1"},{"n":2,"theme":"new:Lumen Ledger"},{"n":3,"theme":null}]}');
  assert.deepEqual([...m], [[1, 't1'], [2, 'new:Lumen Ledger']]);
  assert.equal(parseThemeAssignments('no json').size, 0);
});

test('parseConsolidation: keep and same in; clean groups out; a bare array still reads', () => {
  assert.deepEqual(parseConsolidation('{"groups":[{"keep":2,"same":[1]},{"keep":1,"same":[3]},[4],[5,9,"6"]]}', 6),
    [{ keep: 2, members: [2, 1] }, { keep: null, members: [5, 6] }]);
  assert.deepEqual(parseConsolidation('nothing', 3), []);
});

test('survivor: a broad, more used theme is never absorbed into a narrow one, whatever the model says keep', () => {
  const broad = theme('th-broad', 'concept', 'Slow product setup', 9);
  const narrow = theme('th-narrow', 'concept', 'Template import errors', 2);
  assert.equal(survivor([broad, narrow], narrow), broad, 'the model said keep the narrow one: the broad, more used one survives');
  assert.equal(survivor([broad, narrow], broad), broad);
  assert.equal(survivor([narrow, broad], null), broad);
  const twin = theme('th-twin', 'concept', 'Setup is slow', 9, { created_at: '2026-12-01T00:00:00Z' });
  assert.equal(survivor([broad, twin], twin), twin, 'between equals, the model\'s keep');
});

test('sampleFacts: spread across accounts and categories, in a fixed order', () => {
  const f = (id, account, cat, said = '2026-10-01') => ({ id, account, cat, said });
  const facts = [
    ...Array.from({ length: 10 }, (_, n) => f(`a${n}`, 'co-harborline', 'pain', `2026-10-${String(n + 1).padStart(2, '0')}`)),
    f('b1', 'co-fernpoint', 'pain'), f('c1', 'co-pearl', 'objection'), f('c2', 'co-pearl', 'requirement'),
  ];
  const s = sampleFacts(facts, 5);
  assert.equal(s.length, 5);
  assert.ok(['b1', 'c1', 'c2'].every(id => s.some(x => x.id === id)), 'every account and category before a second from one');
  assert.deepEqual(sampleFacts([...facts].reverse(), 5).map(x => x.id), s.map(x => x.id), 'the input order does not matter');
  assert.deepEqual(orderFacts(s).map(x => x.id), s.map(x => x.id));
  assert.equal(CATALOG_SAMPLE, 300);
  assert.equal(ASSIGN_BATCH, 40);
});

// ---- the backfill: carry over, catalog, assign, consolidate ----

// A workspace written before concepts: one complaint split across categories.
function split() {
  return world([
    fact('o1', 'p-dana', 'risk_signal', 'Onboarding took two months.'),
    fact('o2', 'p-mika', 'objection', 'Setup sounds slow.'),
    fact('o3', 'p-dana', 'risk_signal', 'The CRM sync dropped records.'),
    fact('o4', 'p-rhea', 'requirement', 'Must integrate with the CRM.'),
    fact('o5', 'p-mika', 'objection', 'The integrations look fragile.'),
    fact('o6', 'p-ola', 'pain', 'Integrations break and nobody notices.'),
    fact('n1', 'p-rhea', 'pain', 'The rollout dragged for weeks.', { said: '2026-11-02T10:00:00Z' }),
    fact('n2', 'p-ola', 'objection', 'Worried the rollout will take a quarter.', { said: '2026-11-03T10:00:00Z' }),
    fact('n3', 'p-mika', 'requirement', 'Needs exports to a spreadsheet.', { said: '2026-11-04T10:00:00Z' }),
    fact('n4', 'p-dana', 'objection', 'No spreadsheet export is a dealbreaker.', { said: '2026-11-05T10:00:00Z' }),
    fact('n5', 'p-dana', 'competitor', 'Weighing Lumen Ledger.', { metadata: { entity: 'Lumen Ledger', market_entity_id: 'me-lumen' } }),
    fact('n6', 'p-dana', 'status_quo', 'Uses a shared inbox.'),
    fact('n7', 'p-ola', 'pain', 'Retired.', { row: { invalid_at: '2026-10-20T00:00:00Z' } }),
  ], {
    fact_themes: [
      theme('th-onb', 'risk_signal', 'Slow onboarding', 5, { named_by: 'model' }),
      theme('th-setup2', 'objection', 'Slow setup', 2, { named_by: 'model' }),
      theme('th-sync', 'risk_signal', 'Unreliable CRM sync', 4, { named_by: 'model' }),
      theme('th-crm', 'requirement', 'CRM integration', 2, { named_by: 'model' }),
      theme('th-fragile', 'objection', 'Fragile integrations', 3, { named_by: 'model' }),
      theme('th-unnoticed', 'pain', 'Integrations break unnoticed', 1, { named_by: 'model' }),
      theme('th-lumen', 'competitor', 'Lumen Ledger', 3, { market_entity_id: 'me-lumen' }),
    ],
    claim_themes: [
      link('o1', 'risk_signal', 'th-onb'), link('o2', 'objection', 'th-setup2'), link('o3', 'risk_signal', 'th-sync'),
      link('o4', 'requirement', 'th-crm'), link('o5', 'objection', 'th-fragile'), link('o6', 'pain', 'th-unnoticed'),
    ],
  });
}

const SAME = [/onboard|setup|rollout/i, /crm|integration/i, /spreadsheet|export/i];
// A model that knows the problems: groups the same problem (keep: the first listed, the most used), proposes
// a spreadsheet theme for the catalog, and assigns each fact to its problem's catalog ref.
const fakeModel = (calls, { flaky = false } = {}) => {
  let assigns = 0;
  return async (prompt) => {
    calls.push(prompt);
    if (/^Group the themes/m.test(prompt)) {
      const rows = [...prompt.matchAll(/^(\d+)\. (.+?) \(\d+ facts?\)/gm)];
      const groups = SAME.map(re => rows.filter(([, , name]) => re.test(name)).map(([, n]) => Number(n))).filter(g => g.length > 1);
      return JSON.stringify({ groups: groups.map(([keep, ...same]) => ({ keep, same })) });
    }
    if (/Propose the company's theme catalog/.test(prompt)) {
      return JSON.stringify({ themes: [{ name: 'Slow onboarding', definition: 'dup of a seed' }, { name: 'Spreadsheet exports missing', definition: 'No way to get data out to a spreadsheet; not reporting gaps.' }] });
    }
    assigns++;
    const ref = (re) => [...prompt.matchAll(/^t(\d+) (.+)$/gm)].find(([, , name]) => re.test(name))?.[1];
    const lines = [...prompt.matchAll(/^(\d+)\. \[(\w+)\] (.+)$/gm)];
    return JSON.stringify({ themes: lines.map(([, n, , text]) => {
      if (flaky && assigns % 2 === 0) return { n: Number(n), theme: 'new:Something else' };
      const re = SAME.find(r => r.test(text));
      return { n: Number(n), theme: re ? `t${ref(re)}` : null };
    }) });
  };
};

test('carry over: a complaint split across categories becomes one concept each, every link keeping its category', async () => {
  const db = split();
  const before = JSON.stringify([db.tables.fact_themes, db.tables.claim_themes]);
  const dry = await consolidateThemes(db, WS, fakeModel([]));
  assert.equal(JSON.stringify([db.tables.fact_themes, db.tables.claim_themes]), before, 'a dry run writes nothing');
  assert.deepEqual(dry.merges.map(m => [m.from_name, m.into_name]).sort(), [
    ['CRM integration', 'Unreliable CRM sync'], ['Fragile integrations', 'Unreliable CRM sync'], ['Integrations break unnoticed', 'Unreliable CRM sync'],
    ['Slow setup', 'Slow onboarding'],
  ]);
  await consolidateThemes(db, WS, fakeModel([]), { write: true });
  const live = db.tables.fact_themes.filter(t => !t.merged_into);
  assert.deepEqual(live.map(t => t.name).sort(), ['Lumen Ledger', 'Slow onboarding', 'Unreliable CRM sync']);
  for (const id of ['th-crm', 'th-fragile', 'th-unnoticed']) assert.equal(db.tables.fact_themes.find(t => t.id === id).merged_into, 'th-sync', 'the old id finds its theme');
  assert.deepEqual(db.tables.claim_themes.map(l => [l.claim_id, l.category, l.theme_id]).sort(), [
    ['o1', 'risk_signal', 'th-onb'], ['o2', 'objection', 'th-onb'], ['o3', 'risk_signal', 'th-sync'],
    ['o4', 'requirement', 'th-sync'], ['o5', 'objection', 'th-sync'], ['o6', 'pain', 'th-sync'],
  ]);
  const crm = (await themeCounts(db, WS)).find(t => t.id === 'th-sync');
  assert.deepEqual([crm.facts, crm.accounts, crm.by_category], [4, 3, { objection: 1, pain: 1, requirement: 1, risk_signal: 1 }]);
});

test('backfill dry run: carries over, builds the catalog, assigns mixed kinds against it, writes nothing', async () => {
  const db = split();
  const calls = [];
  const before = JSON.stringify([db.tables.fact_themes, db.tables.claim_themes]);
  const r = await backfillReaderThemes(db, WS, fakeModel(calls));
  assert.equal(JSON.stringify([db.tables.fact_themes, db.tables.claim_themes]), before, 'a dry run writes nothing');
  assert.doesNotMatch(calls.join('\n'), /Weighing Lumen Ledger|shared inbox|Retired/);
  assert.equal(r.carried.length, 4);
  // The catalog: the carried-over seeds, and one new theme with its definition (the duplicate of a seed dropped).
  const names = r.catalog.map(c => c.name);
  assert.ok(names.includes('Slow onboarding') && names.includes('Unreliable CRM sync'));
  assert.ok(!names.includes('Slow setup'), 'merged away before the catalog');
  const sheet = r.catalog.find(c => c.name === 'Spreadsheet exports missing');
  assert.equal(sheet.new, true);
  assert.match(sheet.definition, /not reporting gaps/);
  // One assignment call: four facts of three kinds in one batch.
  const assign = calls.filter(c => /Give each fact its theme/.test(c));
  assert.equal(assign.length, 1);
  assert.match(assign[0], /\[pain\] The rollout/);
  assert.match(assign[0], /\[objection\] Worried the rollout/);
  assert.match(assign[0], /\[requirement\] Needs exports/);
  const by = Object.fromEntries(r.themes.map(t => [t.name, t]));
  assert.deepEqual([by['Slow onboarding'].facts, by['Slow onboarding'].by_category], [2, { pain: 1, objection: 1 }]);
  assert.deepEqual([by['Spreadsheet exports missing'].facts, by['Spreadsheet exports missing'].new, by['Spreadsheet exports missing'].by_category],
    [2, true, { requirement: 1, objection: 1 }]);
  assert.equal(by['Lumen Ledger'].kind, 'competitor');
});

test('backfill --apply: the pending catalog theme is made on first use with its definition, and a second run files nothing', async () => {
  const db = split();
  const calls = [];
  const r = await backfillReaderThemes(db, WS, fakeModel(calls), { write: true, batch: 2 });
  const links = Object.fromEntries(db.tables.claim_themes.map(l => [`${l.claim_id}|${l.category}`, l]));
  assert.equal(links['n1|pain'].theme_id, 'th-onb');
  assert.equal(links['n2|objection'].theme_id, 'th-onb');
  const sheet = db.tables.fact_themes.find(t => t.name === 'Spreadsheet exports missing');
  assert.equal(sheet.category, 'concept');
  assert.match(sheet.description, /not reporting gaps/);
  assert.equal(links['n3|requirement'].theme_id, sheet.id);
  assert.equal(links['n4|objection'].theme_id, sheet.id);
  assert.equal(links['n5|competitor'].via, 'entity');
  assert.equal(r.unthemed, 0);
  const asked = calls.filter(c => /Give each fact its theme/.test(c)).length;
  const again = await backfillReaderThemes(db, WS, fakeModel(calls), { write: true, consolidate: false });
  assert.equal(calls.filter(c => /Give each fact its theme/.test(c)).length, asked, 'nothing left to assign');
  assert.equal(again.themes.length, 0);
});

test('backfill: a batch with no answer is counted and its facts stay for the next run', async () => {
  const db = split();
  const r = await backfillReaderThemes(db, WS, async () => null, { write: true, consolidate: false });
  assert.equal(r.failed_batches, 1);
  assert.equal(db.tables.claim_themes.length, 7, 'the six on file and the named competitor');
});

test('themeFactsByReader: an email thread\'s facts are themed against the live themes, one call, nothing twice (GET-1859)', async () => {
  const db = split();
  const calls = [];
  // n1 and n2 are about setup; n6 is not a themed category; o1 is already themed under its category.
  const r = await themeFactsByReader(db, WS, fakeModel(calls), ['n1', 'n2', 'n6', 'o1', 'missing']);
  assert.equal(calls.length, 1, 'one assignment call');
  assert.match(calls[0], /\[pain\] The rollout dragged/);
  assert.doesNotMatch(calls[0], /shared inbox|Onboarding took two months/);
  assert.equal(r.failed, 0);
  const links = Object.fromEntries(db.tables.claim_themes.map(l => [`${l.claim_id}|${l.category}`, l]));
  assert.equal(links['n1|pain'].theme_id, 'th-onb');
  assert.equal(links['n2|objection'].theme_id, 'th-onb');
  assert.equal(await themeFactsByReader(db, WS, fakeModel(calls), ['n1', 'n2']), null, 'already themed: nothing to do');
  assert.equal(calls.length, 1);
  assert.equal(await themeFactsByReader(db, WS, fakeModel(calls), []), null);
  // A model with no answer, or a database that fails, never throws.
  assert.equal((await themeFactsByReader(split(), WS, async () => null, ['n3'])).failed, 1);
  assert.equal(await themeFactsByReader({ from() { throw new Error('down'); } }, WS, fakeModel([]), ['n3']), null);
});

test('themeAboutUsByReader: a customer\'s complaint about our product gets a live theme, never a new one (GET-1859)', async () => {
  const row = (id, kind, content, extra = {}) => ({ id, workspace_id: WS, home: 'our_product', kind, content, company_id: 'co-pearl', contact_id: 'p-rhea',
    occurred_at: '2026-11-02T10:00:00Z', source_ref: 'source://gmail/t1', retired_at: null, theme_id: null, ...extra });
  const db = split();
  db.tables.about_us_claims = [
    row('a1', 'setup', 'The rollout dragged for weeks.'),
    row('a2', 'bug', 'The CRM sync dropped records again.'),
    row('a3', 'friction', 'Needs exports to a spreadsheet.'), // no live theme fits: left without one
    row('a4', 'feature', 'Wants a rollout calendar.'), // a wish: never themed here
    row('a5', 'bug', 'Other thread, the CRM sync broke.', { source_ref: 'source://gmail/t2' }),
  ];
  const calls = [];
  const r = await themeAboutUsByReader(db, WS, fakeModel(calls), { sourceRef: 'source://gmail/t1' });
  assert.equal(calls.length, 1);
  assert.doesNotMatch(calls[0], /rollout calendar|Other thread/);
  const of = Object.fromEntries(db.tables.about_us_claims.map(x => [x.id, x.theme_id]));
  assert.deepEqual([of.a1, of.a2, of.a3, of.a4, of.a5], ['th-onb', 'th-sync', null, null, null]);
  assert.deepEqual([r.themed, r.rows, r.failed], [2, 3, 0]);
  assert.equal(db.tables.fact_themes.length, split().tables.fact_themes.length, 'no theme made');
  // Without a source, every complaint row not themed yet; a second run has only a3 left.
  const all = await themeAboutUsByReader(db, WS, fakeModel(calls));
  assert.deepEqual([all.themed, all.rows], [1, 2]);
  assert.equal(db.tables.about_us_claims.find(x => x.id === 'a5').theme_id, 'th-sync');
  assert.equal(await themeAboutUsByReader({ from() { throw new Error('down'); } }, WS, fakeModel([])), null);
});

test('stability: the same sample assigned twice against one catalog; a steady model agrees with itself', async () => {
  const steady = await stabilityCheck(split(), WS, fakeModel([]), { batch: 2 });
  assert.equal(steady.facts, 10);
  assert.equal(steady.share, 1);
  assert.ok(steady.catalog.some(c => c.name === 'Spreadsheet exports missing' && c.definition));
  const flaky = await stabilityCheck(split(), WS, fakeModel([], { flaky: true }), { batch: 2 });
  assert.ok(flaky.share < 1);
  assert.ok(flaky.differ.length > 0);
});

// ---- rebuild ----

function rebuildWorld() {
  return world([
    fact('c1', 'p-dana', 'pain', 'Setup took three weeks.'),
    fact('c2', 'p-ola', 'pain', 'Reports go unread.'),
    fact('c3', 'p-mika', 'pain', 'The seat price is steep.'),
    fact('c4', 'p-rhea', 'objection', 'Setup sounds slow.'),
    fact('c5', 'p-rhea', 'pain', 'Setup was slow.'),
    fact('c6', 'p-dana', 'competitor', 'Weighing Lumen Ledger.', { metadata: { entity: 'Lumen Ledger', market_entity_id: 'me-lumen' } }),
  ], {
    fact_themes: [
      theme('th-r', 'concept', 'Reader theme', 1, { named_by: 'model' }),
      theme('th-r-old', 'pain', 'Reader theme twin', 0, { named_by: 'model', merged_into: 'th-r' }),
      theme('th-e', 'pain', 'Embedding theme', 1, { named_by: 'code' }),
      theme('th-h', 'concept', 'Seat price', 1, { named_by: 'human' }),
      theme('th-mix', 'concept', 'Slow setup', 2, { named_by: 'model' }),
      theme('th-lumen', 'competitor', 'Lumen Ledger', 1, { market_entity_id: 'me-lumen' }),
    ],
    claim_themes: [
      link('c1', 'pain', 'th-r'), link('c2', 'pain', 'th-e', 'embedding'), link('c3', 'pain', 'th-h', 'human'),
      link('c4', 'objection', 'th-mix'), link('c5', 'pain', 'th-mix', 'human'), link('c6', 'competitor', 'th-lumen', 'reader'),
    ],
  });
}

test('rebuild: the plan clears reader and embedding links of concepts and the concepts left empty, never a human\'s, never a competitor\'s', async () => {
  const plan = await rebuildPlan(rebuildWorld(), WS);
  assert.deepEqual(plan.links.map(l => l.claim_id).sort(), ['c1', 'c2', 'c4']);
  assert.deepEqual([...plan.themes].sort(), ['th-e', 'th-r', 'th-r-old']);
  assert.equal(plan.factCount.get('th-mix'), 1);
  assert.equal(plan.factCount.get('th-h'), 1);
});

test('rebuild dry run: says what it would clear and themes as if cleared, writes nothing', async () => {
  const db = rebuildWorld();
  const before = JSON.stringify([db.tables.fact_themes, db.tables.claim_themes]);
  const calls = [];
  const r = await backfillReaderThemes(db, WS, fakeModel(calls), { rebuild: true, consolidate: false });
  assert.equal(JSON.stringify([db.tables.fact_themes, db.tables.claim_themes]), before);
  assert.deepEqual(r.rebuild, { links: 3, themes: 3 });
  const assign = calls.find(c => /Give each fact its theme/.test(c));
  assert.match(assign, /Setup took three weeks[\s\S]*/);
  assert.doesNotMatch(assign, /Reader theme|Embedding theme/, 'cleared themes are not in the catalog');
  assert.doesNotMatch(assign, /The seat price is steep/, 'a human\'s link stays');
});

test('rebuild --apply: clears, keeps human links, human themes and competitors, then themes again', async () => {
  const db = rebuildWorld();
  await backfillReaderThemes(db, WS, async () => null, { rebuild: true, write: true, consolidate: false });
  assert.deepEqual(db.tables.claim_themes.map(l => [l.claim_id, l.theme_id]).sort(), [['c3', 'th-h'], ['c5', 'th-mix'], ['c6', 'th-lumen']]);
  assert.deepEqual(db.tables.fact_themes.map(t => t.id).sort(), ['th-h', 'th-lumen', 'th-mix']);
  assert.equal(db.tables.fact_themes.find(t => t.id === 'th-mix').fact_count, 1);
});

// ---- the migration ----

test('the concept migration only names columns fact_themes has, and adds no check that older code would break', () => {
  const sql = readFileSync(new URL('../../../supabase/migrations/2026_12_08_concept_themes.sql', import.meta.url), 'utf8');
  const schema = readFileSync(new URL('../../../supabase/schema.sql', import.meta.url), 'utf8');
  const table = schema.match(/CREATE TABLE public\.fact_themes \(([\s\S]*?)\n\);/)[1];
  const cols = new Set([...table.matchAll(/^\s+(\w+) /gm)].map(m => m[1]));
  const update = sql.match(/UPDATE public\.fact_themes SET ([\s\S]*?);/)[1];
  for (const c of ['category', 'updated_at', 'market_entity_id']) {
    assert.match(update, new RegExp(`\\b${c}\\b`));
    assert.ok(cols.has(c), `fact_themes.${c} is in schema.sql`);
  }
  assert.match(update, /category NOT IN \('competitor', 'concept'\)/);
  assert.doesNotMatch(sql, /ADD CONSTRAINT|CHECK \(/);
  assert.match(schema, /COMMENT ON TABLE public\.fact_themes IS 'GET-1840, GET-1845: a workspace''s themes\. category is concept/, 'schema.sql regenerated');
});
