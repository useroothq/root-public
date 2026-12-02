// Every workspace gets the same deals board (GET-1087): one with no stages saved and no CRM pipeline
// still has a ladder to draw, the suggested one for its business type.
//
// Run: node --test apps/api/tests/stagesToShow.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stagesToShow } from '../src/routes/api/workspaces.mjs';

test('saved stages are what the board shows', () => {
  const saved = [{ key: 'intro', label: 'Intro', kind: 'active', sort_order: 0 }];
  assert.equal(stagesToShow(saved), saved);
});

test('none saved: the suggested ladder, sales-led unless the workspace sells software', () => {
  assert.deepEqual(stagesToShow([]).filter(s => s.kind === 'active').map(s => s.label), ['Lead', 'Qualification', 'Negotiation']);
  assert.equal(stagesToShow([], { businessType: 'software' })[0].label, 'Signed Up');
});

test('a CRM pipeline with no ladder is left to the CRM, never a made-up one', () => {
  assert.deepEqual(stagesToShow([], { pipelineRef: 'p1' }), []);
});
