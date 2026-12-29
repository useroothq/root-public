// GET-1840: search counts themes through the Pulse. `themes` lists a category's themes with their
// facts and distinct accounts in a period, counting only what the reader may see; `theme` opens one.
// Invented world, fake embeddings.
//
// Run: pnpm --filter @useroothq/core build && node --test apps/api/tests/pulseThemes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { factThemes } from '@useroothq/core';
import { memDb } from '../../../packages/core/test/helpers/memDb.mjs';
import { themesResponse } from '../src/routes/v2/pulse.mjs';

const WS = 'ws-1';
const fact = (id, entity, content, vec, said) => ({
  id, workspace_id: WS, entity_id: entity, property: `note.${id}`, invalid_at: null, valid_from: `${said}T09:00:00Z`,
  embedding: JSON.stringify(vec), value: { category: 'objection', content, metadata: {} },
});
const SLOW = [1, 0.05, 0], SLOW2 = [0.96, 0.1, 0.1], PRICE = [0, 1, 0.1];

async function world() {
  const db = memDb({
    claims: [
      fact('a1', 'p-dana', 'Worried setup will take months.', SLOW, '2026-10-01'),
      fact('a2', 'p-ola', 'Rollout looks slow for a team our size.', SLOW2, '2026-10-03'),
      fact('a3', 'p-mika', 'Afraid onboarding drags on.', SLOW, '2026-11-02'),
      fact('a4', 'p-mika', 'Too expensive per seat.', PRICE, '2026-10-04'),
    ],
    relationships: [
      { workspace_id: WS, from_entity_id: 'p-dana', to_entity_id: 'co-harborline', type: 'works_at', valid_to: null },
      { workspace_id: WS, from_entity_id: 'p-ola', to_entity_id: 'co-harborline', type: 'works_at', valid_to: null },
      { workspace_id: WS, from_entity_id: 'p-mika', to_entity_id: 'co-fernpoint', type: 'works_at', valid_to: null },
    ],
    fact_themes: [], claim_themes: [], memory_beliefs: [], market_entities: [],
  });
  await factThemes.backfillThemes(db, WS, { write: true, threshold: 0.8 });
  return db;
}
const everyone = (db) => ({ visibleFacts: new Set(db.tables.claims.map(c => c.id)), anonFacts: new Set(), hidden: new Set(),
  names: new Map([['co-harborline', 'Harborline'], ['co-fernpoint', 'Fernpoint']]) });

test('themes: a category\'s themes with facts and distinct accounts, most accounts first, with their definitions', async () => {
  const db = await world();
  const r = await themesResponse(db, WS, { themes: 'objection' }, everyone(db));
  assert.equal(r.status, 200);
  assert.equal(r.body.category, 'objection');
  const [top, next] = r.body.themes;
  assert.equal(top.facts, 3);
  assert.equal(top.accounts, 2, 'two people at Harborline count once');
  assert.equal(next.facts, 1);
  assert.match(r.body.definitions.accounts, /Distinct accounts/);
});

test('themes: a period narrows the count', async () => {
  const db = await world();
  const r = await themesResponse(db, WS, { themes: 'all', since: '2026-10-01', until: '2026-11-01' }, everyone(db));
  assert.equal(r.body.category, 'all');
  assert.equal(r.body.themes[0].facts, 2);
  assert.equal(r.body.themes[0].accounts, 1);
});

test('themes: only facts the reader may see count', async () => {
  const db = await world();
  const r = await themesResponse(db, WS, { themes: 'objection' }, { ...everyone(db), visibleFacts: new Set(['a3', 'a4']) });
  assert.deepEqual(r.body.themes.map(t => [t.facts, t.accounts]), [[1, 1], [1, 1]]);
});

test('theme: one theme with its facts; a hidden record is left unnamed', async () => {
  const db = await world();
  const id = db.tables.claim_themes.find(l => l.claim_id === 'a1').theme_id;
  const r = await themesResponse(db, WS, { theme: id }, { ...everyone(db), hidden: new Set(['co-fernpoint', 'p-mika']) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.theme.facts.map(f => f.id), ['a3', 'a2', 'a1']);
  assert.equal(r.body.theme.facts[0].account, null);
  assert.deepEqual(r.body.theme.facts[1].account, { id: 'co-harborline', name: 'Harborline' });
});

test('bad input answers 400 or 404, never a guess', async () => {
  const db = await world();
  assert.equal((await themesResponse(db, WS, { themes: 'weather' }, everyone(db))).status, 400);
  assert.equal((await themesResponse(db, WS, { themes: 'pain', since: 'last week' }, everyone(db))).status, 400);
  assert.equal((await themesResponse(db, WS, { theme: 'not-an-id' }, everyone(db))).status, 400);
  assert.equal((await themesResponse(db, WS, { theme: '00000000-0000-4000-8000-000000000000' }, everyone(db))).status, 404);
});
