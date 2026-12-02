// GET-1297: what a facts search may show.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSearchableFact } from '@useroothq/core';

test('a fact found only by same-account expansion did not match the question', () => {
  assert.equal(isSearchableFact({ arms: { expansion: 1 }, value: { content: 'Started working on Root on 28 June' } }), false);
  assert.equal(isSearchableFact({ arms: { keyword: 1, expansion: 1 }, value: { content: 'Expects adoption to be the main objection' } }), true);
});

test('documents and the system\'s own notes are not facts', () => {
  const icp = '# Root ICP\n' + 'Base: 40. '.repeat(60);
  assert.equal(isSearchableFact({ arms: { semantic: 1 }, value: { content: icp, source: 'onboarding' } }), false);
  assert.equal(isSearchableFact({ arms: { keyword: 1 }, value: { content: 'Linked this meeting by speaker name', source: 'identity_resolution' } }), false);
  assert.equal(isSearchableFact({ arms: { keyword: 1 }, value: { content: 'x', metadata: { doc_type: 'meeting_notes' } } }), false);
});
