// `staff_change` was promoted from `general` on 2026-09-18 (GET-327) after two weeks of mining,
// across several accounts. It is the only category in the taxonomy that changes state rather
// than describing it — a departure ends the authority claim it contradicts, a new hire is training
// demand, a reorganisation resets who talks to whom.
//
// This pins the category: it is in the taxonomy and reaches the extractor prompt.
//
// Run: node --test packages/core/test/staffChange.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLAIM_CATEGORIES, normalizeClaimCategory, claimCategoryPromptBlock } from '../dist/db/claimCategories.js';

test('the category is in the taxonomy and reaches the extractor prompt', async () => {
  // The prompt block is generated from the taxonomy, so a category that is not in the list is a
  // category the model is never asked for — the quiet way a promotion does nothing.
  assert.ok(CLAIM_CATEGORIES.some(c => c.key === 'staff_change'));
  assert.equal(normalizeClaimCategory('staff_change'), 'staff_change');
  assert.match(claimCategoryPromptBlock(), /staff_change/);
});
