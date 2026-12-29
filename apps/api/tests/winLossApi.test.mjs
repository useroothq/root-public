// Runner read-only MCP config and lease durations (GET-1375).
//
// Run: node --test apps/api/tests/winLossApi.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runnerMcp } from '../src/routes/v2/runner.mjs';
import { leaseFor, LEASE_MS, TOOL_LEASE_MS } from '../src/lib/ownBackfill.mjs';

test("the runner is told the read-only MCP, and a lookup call's lease outlasts its 20 minutes", () => {
  assert.equal(runnerMcp('https://mcp.example/mcp').url, 'https://mcp.example/mcp?toolset=read');
  assert.ok(!runnerMcp().tools.includes('record'));
  assert.equal(leaseFor({ tools: 'revgraph_read' }), TOOL_LEASE_MS);
  assert.equal(leaseFor({}), LEASE_MS);
  assert.ok(TOOL_LEASE_MS > 20 * 60_000);
});
