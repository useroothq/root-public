// Themes (GET-1840): facts that say the same thing join one countable theme. Join / new / merge on
// fake, deterministic embeddings; an idempotent backfill; competitor resolution through what an
// account uses; and the counts search serves. Invented world only.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/themes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from './helpers/memDb.mjs';
import {
  themeKeys, nearestTheme, nextCentroid, seedName, isVagueName, resolveVagueMention, cosine,
  themer, themeClaims, backfillThemes, mergeThemes, liveThemeId, themeCounts, themePage, tagsByClaim, themeRecordTags,
  buildThemeNamePrompt, parseThemeNames, nameThemes,
} from '../dist/themes/themes.mjs';
import { METRICS } from '../dist/metrics/index.mjs';

const WS = 'ws-1';
// Concept axes: setup, pricing, reporting, other. Paraphrases sit near one axis.
const SETUP = [[1, 0.1, 0, 0], [0.95, 0, 0.2, 0.05], [0.9, 0.15, 0.1, 0.05]];
const PRICING = [0.05, 1, 0, 0.1];
const REPORTING = [0, 0.1, 1, 0];

let n = 0;
const fact = (id, entity, category, content, embedding, said = '2026-10-01', extra = {}) => ({
  id, workspace_id: WS, entity_id: entity, property: `note.${id}`, invalid_at: null, valid_from: `${said}T10:00:00Z`, computed_at: `${said}T10:00:00Z`,
  embedding: embedding ? JSON.stringify(embedding) : null,
  value: { category, content, source: 'signal_extraction', metadata: { ...(extra.metadata ?? {}) }, ...(extra.label ? { label: extra.label } : {}) },
  ...(extra.row ?? {}), _n: ++n,
});
const worksAt = (person, company) => ({ id: `r-${person}`, workspace_id: WS, from_entity_id: person, to_entity_id: company, type: 'works_at', valid_to: null });

function world() {
  return memDb({
    claims: [
      fact('c1', 'p-dana', 'pain', 'Setup was slow for the Harborline team.', SETUP[0], '2026-10-01', { label: 'Slow setup' }),
      fact('c2', 'p-mika', 'pain', 'The first week was a slog.', SETUP[1], '2026-10-05'),
      fact('c3', 'p-rhea', 'pain', 'It took longer than you said to get going.', SETUP[2], '2026-10-09'),
      fact('c4', 'p-dana', 'pain', 'The price per seat is too high for the field team.', PRICING, '2026-10-02'),
      fact('c5', 'p-ola', 'pain', 'Setup dragged on for two weeks.', SETUP[0], '2026-08-01'),
      fact('c6', 'p-dana', 'status_quo', 'Leads are handled in a shared inbox.', REPORTING, '2026-10-03'),
      fact('c7', 'p-mika', 'pain', 'An old fact, replaced since.', SETUP[0], '2026-10-04', { row: { invalid_at: '2026-10-20T00:00:00Z' } }),
    ],
    relationships: [worksAt('p-dana', 'co-harborline'), worksAt('p-ola', 'co-harborline'), worksAt('p-mika', 'co-fernpoint'), worksAt('p-rhea', 'co-pearl')],
    fact_themes: [], claim_themes: [], memory_beliefs: [], market_entities: [],
  });
}

// ---- pure ----

test('themeKeys: a themed category plus its themed Pulse tags, once each', () => {
  assert.deepEqual(themeKeys('pain', ['friction', 'pain', 'decision']), ['pain', 'friction']);
  assert.deepEqual(themeKeys('status_quo', []), []);
  assert.deepEqual(themeKeys('general', ['bug']), ['bug']);
});

test('nearestTheme: highest cosine above the threshold, ties to the older theme, merged themes never', () => {
  const themes = [
    { id: 'b', created_at: '2026-02-01', centroid: [1, 0] },
    { id: 'a', created_at: '2026-01-01', centroid: [1, 0] },
    { id: 'm', created_at: '2025-01-01', centroid: [1, 0], merged_into: 'a' },
    { id: 'p', created_at: '2025-01-01', centroid: [0, 1] },
  ];
  assert.equal(nearestTheme([1, 0.01], themes, 0.6).theme.id, 'a');
  assert.equal(nearestTheme([0, 1], themes, 0.99).theme.id, 'p');
  assert.equal(nearestTheme([0.7, 0.7], themes, 0.9), null);
});

test('nextCentroid: a running mean kept at unit length', () => {
  const c = nextCentroid(nextCentroid(null, 0, [2, 0]), 1, [0, 2]);
  assert.ok(Math.abs(cosine(c, [1, 1]) - 1) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...c) - 1) < 1e-9);
});

test('seedName: the chip label, else the first words; the first sentence as the description', () => {
  assert.deepEqual(seedName({ label: 'slow setup', content: 'Setup was slow. More words.' }), { name: 'Slow setup', description: 'Setup was slow.' });
  assert.equal(seedName({ content: 'the first week was a slog for every one of the four reps on the team' }).name, 'The first week was a slog for every…');
});

test('isVagueName: pointing words are vague, proper names are not', () => {
  for (const v of ['', null, 'our CS platform', 'the onboarding module', 'their current tool', 'an in-house script']) assert.equal(isVagueName(v), true, String(v));
  for (const v of ['Ember Desk', 'Tallyhook', 'Lumen Ledger']) assert.equal(isVagueName(v), false, v);
});

test('resolveVagueMention: conservative', () => {
  const ember = { ref: 'me-ember', name: 'Ember Desk', texts: ['Fernpoint runs support on Ember Desk as its CS platform.'] };
  const tally = { ref: 'me-tally', name: 'Tallyhook', texts: ['Their CRM is Tallyhook.'] };
  // One thing the account uses, and the mention points at something they have.
  assert.equal(resolveVagueMention('They may use the onboarding module in our CS platform instead.', [ember])?.ref, 'me-ember');
  // Two: only the one sharing a distinctive word ("cs").
  assert.equal(resolveVagueMention('the module in their CS platform', [ember, tally])?.ref, 'me-ember');
  // Two, and nothing distinctive in common: unresolved.
  assert.equal(resolveVagueMention('the module in their current platform', [ember, tally]), null);
  // An indefinite mention points at nothing the account has.
  assert.equal(resolveVagueMention('a cheaper tool they saw at a conference', [ember]), null);
  // Nothing known on the account.
  assert.equal(resolveVagueMention('our CS platform', []), null);
});

// ---- join / new / merge ----

test('join and new: paraphrases join one theme, a different pain starts its own, other categories and retired facts stay out', async () => {
  const db = world();
  const t = themer(db, WS, { threshold: 0.8 });
  await t.add(['c1', 'c2', 'c3', 'c4', 'c6', 'c7']);
  const themes = db.tables.fact_themes;
  assert.equal(themes.length, 2);
  const setup = themes.find(x => x.name === 'Slow setup');
  assert.ok(setup, 'named from the first fact said');
  assert.equal(setup.fact_count, 3);
  assert.equal(setup.category, 'concept', 'a theme is a concept; the fact keeps its category on its link');
  assert.ok(db.tables.claim_themes.every(l => l.category === 'pain'));
  assert.equal(setup.first_said_at, '2026-10-01T10:00:00Z');
  assert.equal(setup.last_said_at, '2026-10-09T10:00:00Z');
  const links = db.tables.claim_themes;
  assert.deepEqual(links.map(l => l.claim_id).sort(), ['c1', 'c2', 'c3', 'c4']);
  assert.ok(links.filter(l => l.theme_id === setup.id).every(l => l.via === 'embedding' && l.similarity >= 0.8));
  assert.equal(t.counts.created, 2);
  assert.equal(t.counts.joined, 2);
});

test('idempotent: running again files nothing twice', async () => {
  const db = world();
  await themeClaims(db, WS, ['c1', 'c2', 'c3', 'c4'], { threshold: 0.8 });
  const before = JSON.stringify([db.tables.fact_themes.length, db.tables.claim_themes.length]);
  const again = await themeClaims(db, WS, ['c1', 'c2', 'c3', 'c4'], { threshold: 0.8 });
  assert.equal(again.linked, 0);
  assert.equal(again.already, 4);
  assert.equal(JSON.stringify([db.tables.fact_themes.length, db.tables.claim_themes.length]), before);
});

test('a fact with no embedding is counted, never guessed', async () => {
  const db = world();
  db.tables.claims.push(fact('c9', 'p-dana', 'pain', 'No vector yet.', null));
  const c = await themeClaims(db, WS, ['c9']);
  assert.equal(c.no_embedding, 1);
  assert.equal(db.tables.claim_themes.length, 0);
});

test('merge: close themes merge, smaller into larger; the old id points at the survivor', async () => {
  const db = world();
  // A strict threshold splits the paraphrases into several themes.
  const t = themer(db, WS, { threshold: 0.999 });
  await t.add(['c1', 'c2', 'c3', 'c5']);
  const setupThemes = db.tables.fact_themes.filter(x => x.category === 'concept');
  assert.ok(setupThemes.length >= 3);
  const merges = await t.tidy('pain', 0.9);
  assert.ok(merges.length >= 2);
  const live = db.tables.fact_themes.filter(x => !x.merged_into);
  assert.equal(live.length, 1);
  const survivor = live[0];
  assert.equal(survivor.fact_count, 4);
  assert.ok(db.tables.claim_themes.every(l => l.theme_id === survivor.id));
  for (const m of merges) assert.equal(await liveThemeId(db, WS, m.from), survivor.id);
  const page = await themePage(db, WS, merges[0].from);
  assert.equal(page.id, survivor.id);
  assert.equal(page.merged_from, merges[0].from);
});

test('mergeThemes by hand: concepts merge whatever their old category; a competitor never into a concept', async () => {
  const db = world();
  await themeClaims(db, WS, ['c1', 'c4'], { threshold: 0.8 });
  const [a, b] = db.tables.fact_themes;
  await mergeThemes(db, WS, b.id, a.id);
  assert.equal(db.tables.fact_themes.find(x => x.id === b.id).merged_into, a.id);
  assert.ok(db.tables.claim_themes.every(l => l.theme_id === a.id));
  db.tables.fact_themes.push({ id: 'old-goal', workspace_id: WS, category: 'goal', name: 'x', fact_count: 0, merged_into: null });
  await mergeThemes(db, WS, 'old-goal', a.id);
  db.tables.fact_themes.push({ id: 'other', workspace_id: WS, category: 'competitor', name: 'Lumen Ledger', fact_count: 0, merged_into: null });
  await assert.rejects(() => mergeThemes(db, WS, 'other', a.id), /do not merge/);
});

// ---- backfill ----

test('backfill: dry writes nothing; write themes every live fact; a second write changes nothing', async () => {
  const db = world();
  const dry = await backfillThemes(db, WS, { threshold: 0.8 });
  assert.equal(db.tables.fact_themes.length, 0);
  assert.equal(db.tables.claim_themes.length, 0);
  assert.equal(dry.counts.linked, 5);
  assert.equal(dry.themes.length, 2);

  const wrote = await backfillThemes(db, WS, { write: true, threshold: 0.8 });
  assert.equal(wrote.counts.linked, 5);
  const snapshot = JSON.stringify(db.tables.claim_themes.map(l => [l.claim_id, l.theme_id]).sort());
  const again = await backfillThemes(db, WS, { write: true, threshold: 0.8 });
  assert.equal(again.counts.linked, 0);
  assert.equal(JSON.stringify(db.tables.claim_themes.map(l => [l.claim_id, l.theme_id]).sort()), snapshot);
  assert.equal(db.tables.fact_themes.filter(x => !x.merged_into).length, 2);
});

test('Pulse tags: a fact under a point tagged friction joins a friction theme too', async () => {
  const db = world();
  db.tables.memory_beliefs.push({ id: 'b1', workspace_id: WS, status: 'current', scope_entity_id: 'p-dana', tags: ['friction', 'decision'], source_claim_ids: ['c1', 'c6'] });
  const tags = await tagsByClaim(db, WS);
  assert.deepEqual(tags.get('c1'), ['friction']);
  await themeRecordTags(db, WS, 'p-dana', { threshold: 0.8 });
  const keys = db.tables.claim_themes.map(l => `${l.claim_id}:${l.category}`).sort();
  assert.deepEqual(keys, ['c1:friction', 'c1:pain', 'c6:friction']);
});

// ---- competitors ----

function competitorWorld() {
  const db = world();
  db.tables.market_entities.push(
    { id: 'me-ember', workspace_id: WS, kind: 'tool', canonical_name: 'Ember Desk', merged_into_id: null },
    { id: 'me-tally', workspace_id: WS, kind: 'tool', canonical_name: 'Tallyhook', merged_into_id: null },
  );
  db.tables.claims.push(
    // Fernpoint uses one tool.
    fact('t1', 'co-fernpoint', 'tech_stack', 'Fernpoint runs support on Ember Desk as its CS platform.', null, '2026-09-01', { metadata: { tool: 'Ember Desk', market_entity_id: 'me-ember' } }),
    fact('k1', 'p-mika', 'competitor', 'They might just use the onboarding module in our CS platform instead.', null, '2026-10-01', { metadata: { entity: 'our CS platform' } }),
    // Harborline uses two; the mention says which.
    fact('t2', 'co-harborline', 'tech_stack', 'Harborline runs support on Ember Desk, their CS platform.', null, '2026-09-01', { metadata: { tool: 'Ember Desk', market_entity_id: 'me-ember' } }),
    fact('t3', 'p-ola', 'tech_stack', 'Their CRM is Tallyhook.', null, '2026-09-01', { metadata: { tool: 'Tallyhook', market_entity_id: 'me-tally' } }),
    fact('k2', 'p-dana', 'competitor', 'Comparing us with the module in their CS platform.', null, '2026-10-02', { metadata: { entity: 'their CS platform' } }),
    fact('k3', 'p-dana', 'competitor', 'Saw a cheaper tool at a conference.', null, '2026-10-03', { metadata: { entity: 'a cheaper tool' } }),
    // Named outright, already resolved.
    fact('k4', 'p-rhea', 'competitor', 'Evaluating Ember Desk for onboarding too.', null, '2026-10-04', { metadata: { entity: 'Ember Desk', market_entity_id: 'me-ember' } }),
  );
  return db;
}

test('competitors: one theme per competitor; a vague mention links through what the account uses', async () => {
  const db = competitorWorld();
  const c = await themeClaims(db, WS, ['k1', 'k2', 'k3', 'k4'], { resolveNames: false });
  const comp = db.tables.fact_themes.filter(x => x.category === 'competitor');
  assert.equal(comp.length, 1);
  assert.equal(comp[0].name, 'Ember Desk');
  assert.equal(comp[0].market_entity_id, 'me-ember');
  const via = Object.fromEntries(db.tables.claim_themes.map(l => [l.claim_id, l.via]));
  assert.deepEqual(via, { k1: 'account', k2: 'account', k4: 'entity' });
  assert.equal(c.unresolved, 1, 'the indefinite mention stays unresolved');
  assert.equal(c.via_account, 2);
});

test('competitors: a named competitor with no market entity yet groups by its name in a dry run', async () => {
  const db = competitorWorld();
  db.tables.claims.push(
    fact('k5', 'p-rhea', 'competitor', 'Lumen Ledger came up.', null, '2026-10-05', { metadata: { entity: 'Lumen Ledger' } }),
    fact('k6', 'p-mika', 'competitor', "Lumen Ledger's pricing is lower.", null, '2026-10-06', { metadata: { entity: "Lumen Ledger's" } }),
  );
  const t = themer(db, WS, { dry: true });
  await t.add(['k5', 'k6']);
  const themes = await t.themesOf('competitor');
  assert.equal(themes.length, 1);
  assert.equal(themes[0].fact_count, 2);
  assert.equal(db.tables.fact_themes.length, 0);
});

// ---- serving ----

test('themeCounts: distinct accounts (a company counts once), a period, and only facts the reader may see', async () => {
  const db = world();
  await backfillThemes(db, WS, { write: true, threshold: 0.8 });
  const all = await themeCounts(db, WS, { category: 'pain' });
  const setupId = db.tables.claim_themes.find(l => l.claim_id === 'c1').theme_id;
  const setup = all.find(x => x.id === setupId);
  // Named from the first fact said (c5, in August), not the first filed.
  assert.equal(setup.name, 'Setup dragged on for two weeks');
  // c1 (Harborline), c2 (Fernpoint), c3 (Pearl), c5 (Harborline again).
  assert.equal(setup.facts, 4);
  assert.equal(setup.accounts, 3);
  assert.equal(all[0].id, setup.id, 'most accounts first');

  const autumn = await themeCounts(db, WS, { category: 'pain', since: '2026-09-01', until: '2026-11-01' });
  assert.equal(autumn.find(x => x.id === setup.id).facts, 3);

  const seen = await themeCounts(db, WS, { category: 'pain', visibleFacts: new Set(['c1', 'c4']) });
  assert.equal(seen.find(x => x.id === setup.id).facts, 1);
  assert.equal(seen.find(x => x.id === setup.id).accounts, 1);

  assert.deepEqual(await themeCounts(db, WS, { category: 'goal' }), []);
});

test('themePage: facts newest first; a record the reader may not open is left unnamed', async () => {
  const db = world();
  await backfillThemes(db, WS, { write: true, threshold: 0.8 });
  const id = db.tables.claim_themes.find(l => l.claim_id === 'c1').theme_id;
  const names = new Map([['p-dana', 'Dana Reyes'], ['co-harborline', 'Harborline']]);
  const page = await themePage(db, WS, id, { names, hidden: new Set(['p-rhea', 'co-pearl']) });
  assert.deepEqual(page.facts.map(f => f.id), ['c3', 'c2', 'c1', 'c5']);
  assert.equal(page.accounts, 3);
  assert.deepEqual(page.facts.find(f => f.id === 'c1').account, { id: 'co-harborline', name: 'Harborline' });
  assert.equal(page.facts.find(f => f.id === 'c3').record, null);
  assert.equal(page.facts.find(f => f.id === 'c3').account, null);
});

test('naming through the model: prompt, parse, and only code-named themes with enough facts', async () => {
  const db = world();
  await backfillThemes(db, WS, { write: true, threshold: 0.8 });
  const prompt = buildThemeNamePrompt([{ category: 'pain', samples: ['Setup was slow.'] }]);
  assert.match(prompt, /Setup was slow/);
  assert.equal(parseThemeNames('nope', [{ id: 'x' }]).size, 0);
  let asked = null;
  const r = await nameThemes(db, WS, async (p) => { asked = p; return '{"names":[{"n":1,"name":"Setup takes longer than promised","description":"Getting started takes weeks."}]}'; });
  assert.equal(r.named, 1);
  assert.match(asked, /first week was a slog/);
  const t = db.tables.fact_themes.find(x => x.named_by === 'model');
  assert.equal(t.name, 'Setup takes longer than promised');
});

test('semantic layer: theme counts are defined once', () => {
  for (const k of ['theme_facts', 'theme_accounts']) {
    assert.equal(METRICS[k].unit, 'count');
    assert.ok(METRICS[k].served_by);
    assert.ok(METRICS[k].definition().length > 20);
  }
});
