// A run says when it ended (GET-1544).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runOutcomeForTest as runOutcome } from '../dist/services/automationRun.mjs';

test('a run that finished or failed says when; one that waits does not', () => {
  assert.ok(Date.parse(runOutcome({ delivered: 'rows_saved:1 row to ICP buyers' }).finished_at));
  assert.ok(Date.parse(runOutcome({ failed: true, message: 'no' }).finished_at));
  assert.equal(runOutcome({ waiting: true, until: '2026-12-01T00:00:00Z', index: 2 }).finished_at, undefined);
  assert.equal(runOutcome({ paused: true, index: 2 }).finished_at, undefined);
});
