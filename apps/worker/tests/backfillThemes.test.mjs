// GET-1840: the themes backfill is a dry run unless --write. GET-1845: the reader mode carries the themes
// on file over to concepts, builds the catalog and assigns the facts on file against it; dry unless
// --apply (or --write). --stability and --rebuild read.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { args, readerReport, mergeReport, catalogReport, themesAsker } from '../src/backfillThemes.mjs';

test('backfill themes: dry by default; --write, --join and --merge read', () => {
  assert.equal(args(['--workspace', 'w']).write, false);
  const o = args(['--workspace', 'w', '--write', '--join', '0.7', '--merge', '0.9', '--name']);
  assert.deepEqual([o.workspace, o.write, o.join, o.merge, o.name], ['w', true, 0.7, 0.9, true]);
});

test('reader mode: --reader, --apply, --batch, --sample and --limit read; dry by default', () => {
  const dry = args(['--workspace', 'w', '--reader']);
  assert.deepEqual([dry.reader, dry.write, dry.batch, dry.sample, dry.limit, dry.rebuild, dry.stability], [true, false, 40, 300, null, false, false]);
  const o = args(['--workspace', 'w', '--reader', '--apply', '--batch', '25', '--limit', '100', '--sample', '120']);
  assert.deepEqual([o.reader, o.write, o.batch, o.limit, o.sample], [true, true, 25, 100, 120]);
  assert.equal(args(['--batch', '9999']).batch, 100);
});

test('--rebuild implies the reader mode and stays dry without --apply; --stability reads', () => {
  const r = args(['--workspace', 'w', '--rebuild']);
  assert.deepEqual([r.rebuild, r.reader, r.write], [true, true, false]);
  assert.equal(args(['--workspace', 'w', '--rebuild', '--apply']).write, true);
  assert.equal(args(['--workspace', 'w', '--stability']).stability, true);
});

test('reader mode report: per kind, facts, distinct accounts and facts per category, new themes marked', () => {
  const lines = readerReport([
    { id: 'a', kind: 'concept', name: 'Slow onboarding', new: false, facts: 12, accounts: 7, by_category: { pain: 8, objection: 4 } },
    { id: 'b', kind: 'concept', name: 'Reports nobody reads', new: true, facts: 3, accounts: 2, by_category: { pain: 3 } },
    { id: 'c', kind: 'competitor', name: 'Lumen Ledger', new: false, facts: 4, accounts: 3, by_category: { competitor: 4 } },
  ]);
  assert.ok(lines.includes('## concept: 2 theme(s), 1 new'));
  assert.ok(lines.some(l => /12 facts\s+7 accounts {2}Slow onboarding {2}\[pain 8, objection 4\]$/.test(l)));
  assert.ok(lines.some(l => /\(new\) Reports nobody reads/.test(l)));
  assert.ok(lines.includes('## competitor: 1 theme(s), 0 new'));
});

test('catalog report: every theme with its definition, new ones marked', () => {
  const lines = catalogReport([
    { name: 'Slow onboarding', definition: 'Signed to live drags; not handoff gaps.', new: false, facts: 9 },
    { name: 'Spreadsheet exports missing', definition: 'No way to get data out.', new: true, facts: 2 },
  ]);
  assert.equal(lines[1], '## catalog: 2 theme(s), 1 new');
  assert.ok(lines.includes('     9  Slow onboarding: Signed to live drags; not handoff gaps.'));
  assert.ok(lines.includes('     2  (new) Spreadsheet exports missing: No way to get data out.'));
  assert.deepEqual(catalogReport([]), []);
});

test('consolidate mode: --consolidate and --no-consolidate read; the merge report groups by survivor', () => {
  assert.equal(args(['--workspace', 'w', '--consolidate']).consolidate, true);
  assert.equal(args(['--workspace', 'w', '--reader']).noConsolidate, false);
  assert.equal(args(['--workspace', 'w', '--reader', '--no-consolidate']).noConsolidate, true);
  const lines = mergeReport([
    { from: 'b', from_name: 'Fragile integrations', into: 'a', into_name: 'Unreliable CRM sync', facts: 1, by: 'model' },
    { from: 'c', from_name: 'Integrations break unnoticed', into: 'a', into_name: 'Unreliable CRM sync', facts: 2, by: 'model' },
  ], 'carried over');
  assert.deepEqual(lines, ['', '## carried over', '  Unreliable CRM sync <= Fragile integrations (1) by model, Integrations break unnoticed (2) by model']);
  assert.deepEqual(mergeReport([]), []);
});

test('reader mode asks through the door as the workspace without a temperature override, and a failed call is no answer', async () => {
  const seen = [];
  const ask = themesAsker('ws-9', { door: async (req) => { seen.push(req); return { content: [{ type: 'text', text: '{"themes":[]}' }] }; } });
  assert.equal(await ask('prompt', 'themes_assign'), '{"themes":[]}');
  assert.deepEqual(seen[0].meter, { workspaceId: 'ws-9' });
  assert.equal(seen[0].feature, 'themes_assign');
  assert.equal(seen[0].temperature, undefined);
  const failing = themesAsker('ws-9', { door: async () => { throw new Error('down'); } });
  assert.equal(await failing('p', 'themes_assign'), null);
});
