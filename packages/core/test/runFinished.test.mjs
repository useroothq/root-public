// A run says when it ended, and a data step's model calls land on the run (GET-1544).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runOutcomeForTest as runOutcome } from '../dist/services/automationRun.mjs';
import { runMeter } from '../dist/services/dataSteps.mjs';

const RUN = '11111111-1111-4111-8111-111111111111';

test('a run that finished or failed says when; one that waits does not', () => {
  assert.ok(Date.parse(runOutcome({ delivered: 'rows_saved:1 row to ICP buyers' }).finished_at));
  assert.ok(Date.parse(runOutcome({ failed: true, message: 'no' }).finished_at));
  assert.equal(runOutcome({ waiting: true, until: '2026-12-01T00:00:00Z', index: 2 }).finished_at, undefined);
  assert.equal(runOutcome({ paused: true, index: 2 }).finished_at, undefined);
});

test('a data step meters its model calls on the run and the step', () => {
  assert.deepEqual(runMeter('ws', { runId: RUN }, 3), { workspaceId: 'ws', requestId: `automation-run:${RUN}:step:3` });
  assert.deepEqual(runMeter('ws', {}, 3), { workspaceId: 'ws' }, 'outside a run: just the workspace');
  assert.deepEqual(runMeter('ws', { runId: RUN }, null), { workspaceId: 'ws' });
});
