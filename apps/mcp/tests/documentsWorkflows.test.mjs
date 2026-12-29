// Operational workflows and personal documents on MCP (GET-1941):
// `documents` and `workflows` are first-class default tools, distinct from buying-intent `plays`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, CORE_TOOLS } from '../src/server.js';
import { OLD_TOOL_NAMES, TOOL_HINTS, TOOL_TITLES } from '../src/toolHints.js';
import { TOOL_RULES } from '../../../packages/core/src/policy/actions.mjs';

test('documents and workflows are first-class default MCP tools separate from plays', () => {
  assert.ok(CORE_TOOLS.has('documents'), 'documents must be in CORE_TOOLS');
  assert.ok(CORE_TOOLS.has('workflows'), 'workflows must be in CORE_TOOLS');
  assert.equal(OLD_TOOL_NAMES.workflows, undefined, 'workflows must no longer alias to plays');
  assert.ok(TOOL_HINTS.documents, 'documents needs TOOL_HINTS');
  assert.ok(TOOL_HINTS.workflows, 'workflows needs TOOL_HINTS');
  assert.equal(TOOL_TITLES.documents, 'Documents');
  assert.equal(TOOL_TITLES.workflows, 'Workflows');
  assert.deepEqual(TOOL_RULES.documents, { read: 'viewer', write: 'member' });
  assert.deepEqual(TOOL_RULES.workflows, { read: 'viewer', write: 'member' });

  process.env.ROOT_API_KEY ??= 'k';
  const server = createServer();
  const names = Object.keys(server._registeredTools);
  assert.ok(names.includes('documents'), 'documents registered on default toolset');
  assert.ok(names.includes('workflows'), 'workflows registered on default toolset');
  assert.ok(!names.includes('plays'), 'buying-intent plays stay off default toolset');
});
