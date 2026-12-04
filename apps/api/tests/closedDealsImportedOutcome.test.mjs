// GET-1680: an imported closed deal carries its won revenue into the ICP model.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importedOutcome } from '../src/lib/closedDealsLearn.mjs';

test('an imported closed deal resolves with its won revenue and close moment, so the ICP model can sum it', () => {
  assert.deepEqual(importedOutcome('won', 12000, '2026-10-01T00:00:00Z'), { disposition: 'won', score: 1, imported: true, revenue: 12000, decided_by: 'deal', decided_at: '2026-10-01T00:00:00Z' });
  assert.equal(importedOutcome('lost', 12000).revenue, null);
  assert.equal(importedOutcome('won', null).revenue, null);
});
