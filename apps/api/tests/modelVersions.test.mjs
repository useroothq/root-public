// Data model history (GET-1173): every change to objects, fields and links is a version; Undo puts
// each definition back as it was, and refuses when something changed since.
//
// Run: cd apps/api && node --test tests/modelVersions.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { snap, summarize, undoPlan, sameState, changeOf, identityOf } from '../src/lib/modelVersions.mjs';

const field = (over = {}) => ({
  workspace_id: 'ws', object: 'rocket', key: 'status', label: 'Status', type: 'select', options: ['Active', 'Retired'],
  description: '', filled_by: 'person', edit_policy: 'editable', position: 0, archived_at: null, config: null,
  created_at: '2026-11-05T00:00:00Z', updated_at: '2026-11-05T00:00:00Z', ...over,
});

test('snap keeps only the columns a version tracks', () => {
  const s = snap('field', field());
  assert.deepEqual(Object.keys(s).sort(), ['archived_at', 'config', 'description', 'edit_policy', 'filled_by', 'label', 'options', 'position', 'type']);
  assert.equal(snap('field', null), null);
  assert.deepEqual(Object.keys(snap('object', { key: 'rocket', label: 'Rocket', plural: 'Rockets', icon: 'box', description: '', archived_at: null })).sort(),
    ['archived_at', 'description', 'icon', 'label', 'plural']);
});

test('sameState ignores key order in jsonb and the format of an archive time', () => {
  assert.ok(sameState('field', field({ config: { a: 1, b: 2 } }), field({ config: { b: 2, a: 1 } })));
  assert.ok(sameState('field', field({ archived_at: '2026-11-05T10:00:00.000Z' }), field({ archived_at: '2026-11-05T10:00:00+00:00' })));
  assert.ok(!sameState('field', field({ archived_at: null }), field({ archived_at: '2026-11-05T10:00:00Z' })));
  assert.ok(!sameState('field', field({ label: 'Status' }), field({ label: 'Stage' })));
});

test('changeOf returns null when nothing tracked changed', () => {
  assert.equal(changeOf('field', field(), field({ updated_at: 'later' })), null);
  const c = changeOf('field', field(), field({ label: 'Stage' }));
  assert.deepEqual(identityOf(c), { kind: 'field', object: 'rocket', key: 'status' });
  assert.equal(c.before.label, 'Status');
  assert.equal(c.after.label, 'Stage');
  assert.equal(changeOf('field', null, field()).before, null);
});

test('summarize says what a version did, in a few words', () => {
  const made = [
    changeOf('object', null, { key: 'rocket', label: 'Rocket', plural: 'Rockets', icon: 'box', description: '', archived_at: null }),
    changeOf('field', null, field()),
    changeOf('field', null, field({ key: 'reusable', label: 'Reusable', type: 'boolean', options: [] })),
  ];
  assert.equal(summarize(made), 'Added Rockets; added Status and Reusable on rocket');
  assert.equal(summarize([changeOf('field', field(), field({ archived_at: 'x' }))]), 'Archived Status on rocket');
  assert.equal(summarize([changeOf('field', field({ archived_at: 'x' }), field())]), 'Restored Status on rocket');
  assert.equal(summarize([changeOf('field', field(), field({ label: 'Stage', options: ['A'] }))]), 'Changed Stage (label, options) on rocket');
  assert.equal(summarize([changeOf('link', null, { key: 'manufacturer', from_object: 'rocket', to_object: 'company', label: 'Manufacturer', inverse_label: 'Rockets', cardinality: 'one', archived_at: null })]),
    'Added link Manufacturer (rocket → company)');
  assert.equal(summarize([]), 'No change');
});

test('undoPlan archives what the version added and restores what it changed', () => {
  const added = changeOf('field', null, field());
  const renamed = changeOf('field', field({ key: 'reusable', label: 'Reuse' }), field({ key: 'reusable', label: 'Reusable' }));
  const current = { field: [field(), field({ key: 'reusable', label: 'Reusable' })], object: [], link: [] };
  const { steps, conflicts } = undoPlan({ changes: [added, renamed] }, current, '2026-11-06T00:00:00Z');
  assert.deepEqual(conflicts, []);
  // Newest first, so a version's later step is undone before its earlier one.
  assert.deepEqual(steps.map(s => [s.key, s.set]), [
    ['reusable', snap('field', field({ key: 'reusable', label: 'Reuse' }))],
    ['status', { archived_at: '2026-11-06T00:00:00Z' }],
  ]);
});

test('undoPlan refuses a definition that changed after the version, and names it', () => {
  const added = changeOf('field', null, field());
  const current = { field: [field({ label: 'Renamed later' })], object: [], link: [] };
  const { steps, conflicts } = undoPlan({ changes: [added] }, current, 'now');
  assert.deepEqual(steps, []);
  assert.deepEqual(conflicts, [{ kind: 'field', object: 'rocket', key: 'status', label: 'Renamed later', reason: 'changed_since' }]);
});

test('undoPlan refuses a definition that is gone', () => {
  const added = changeOf('object', null, { key: 'rocket', label: 'Rocket', plural: 'Rockets', icon: 'box', description: '', archived_at: null });
  const { conflicts } = undoPlan({ changes: [added] }, { field: [], object: [], link: [] }, 'now');
  assert.equal(conflicts[0].reason, 'missing');
});
