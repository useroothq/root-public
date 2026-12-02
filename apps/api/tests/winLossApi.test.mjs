// Win/loss over the API (GET-1375): the built-in jobs by name, a step's model and period kept, the
// memory step accepted, a manual workflow creatable, and the runner told where Root's read-only
// tools are.
//
// Run: node --test apps/api/tests/winLossApi.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { jobOf, stepsIn } from '../src/routes/v2/workflows.mjs';
import { checkFlow } from '../src/lib/flows.mjs';
import { LIVE_TRIGGERS } from '../src/routes/api/automations.mjs';
import { runnerMcp } from '../src/routes/v2/runner.mjs';
import { leaseFor, LEASE_MS, TOOL_LEASE_MS } from '../src/lib/ownBackfill.mjs';

test('the win/loss jobs answer to their names', () => {
  assert.equal(jobOf('Win/loss'), 'win_loss_reason');
  assert.equal(jobOf('win_loss_reason'), 'win_loss_reason');
  assert.equal(jobOf('Win loss report'), 'win_loss_report');
});

test('a memory step and a win/loss job with its model and period save as sent', () => {
  const steps = stepsIn([
    { id: 'mem', type: 'memory', deals: { since: '365d', skip_table: 'Win/loss' } },
    { id: 'why', type: 'agent', action: 'win_loss_reason', instructions: 'Name the rep too.', model: 'sonnet', effort: 'high' },
    { id: 'rep', type: 'agent', action: 'win_loss_report', since: '365d' },
  ]);
  assert.deepEqual(steps[0].config, { deals: { since: '365d', skip_table: 'Win/loss' } });
  assert.equal(steps[1].config.mode, 'pick');
  assert.equal(steps[1].config.job, 'win_loss_reason');
  assert.equal(steps[1].config.extra, 'Name the rep too.');
  assert.equal(steps[1].config.model, 'sonnet');
  assert.equal(steps[1].config.effort, 'high');
  assert.equal(steps[2].config.since, '365d');
  assert.equal(checkFlow({ when: 'manual', steps }).ok, true);
  assert.ok(LIVE_TRIGGERS.has('manual'), 'a run-once workflow can be created');
});

test("the runner is told the read-only MCP, and a lookup call's lease outlasts its 20 minutes", () => {
  assert.equal(runnerMcp('https://mcp.example/mcp').url, 'https://mcp.example/mcp?toolset=read');
  assert.ok(!runnerMcp().tools.includes('record'));
  assert.equal(leaseFor({ tools: 'revgraph_read' }), TOOL_LEASE_MS);
  assert.equal(leaseFor({}), LEASE_MS);
  assert.ok(TOOL_LEASE_MS > 20 * 60_000);
});
