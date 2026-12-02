// A workflow's AI step on its owner's runner gets Root's read-only tools (GET-1375):
// ?toolset=read registers the reads and nothing that writes, so a write can't be listed or called.
//
// Run: node --test apps/mcp/tests/readToolset.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, READ_ONLY_TOOLS } from '../src/server.js';
import { TOOL_HINTS } from '../src/toolHints.js';

const names = (opts) => Object.keys(createServer(opts)._registeredTools);

test('the read toolset registers only the read-only tools, for a call by name too', () => {
  const read = names({ toolset: 'read' });
  assert.deepEqual([...read].sort(), [...READ_ONLY_TOOLS].sort());
  // tools = null is a call by name: still nothing that writes.
  for (const w of ['record', 'save_page', 'workflows', 'tasks', 'pages', 'records']) assert.ok(!read.includes(w), `${w} is not there`);
});

test('every read-only tool says it only reads', () => {
  for (const t of READ_ONLY_TOOLS) assert.equal(TOOL_HINTS[t]?.readOnlyHint, true, t);
});

test('the read toolset still honours what the key may use', () => {
  const read = names({ toolset: 'read', tools: new Set(['search', 'record']) });
  assert.deepEqual(read, ['search']);
});
