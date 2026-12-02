// Automation limits: one plan at levels (GET-1445) has no count limit on any level or the trial.
// A workspace with no plan keeps none running. What a run costs is metered, not how many there are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { automationLimit } from '../src/lib/plans.mjs';

test('every level and the trial have no automation limit; no plan has none', () => {
  for (const id of ['level_1', 'level_5', 'white_glove', 'enterprise', 'trial']) assert.equal(automationLimit(id), null, id);
  for (const legacy of ['api', 'starter', 'custom']) assert.equal(automationLimit(legacy), null, legacy);
  assert.equal(automationLimit('free'), 0);
  assert.equal(automationLimit(undefined), 0);
});
