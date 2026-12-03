// GET-1753: an engine v2 read runs as its workspace's, so a Codex workspace's read goes to its runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentWorkspace } from '@useroothq/core';
import { readWithEngineV2 } from '../src/signals/engineV2Live.mjs';

test('the read runs inside its workspace, so the model door can route it', async () => {
  const seen = [];
  const stop = new Error('stop here');
  const supabase = { from() { seen.push(currentWorkspace()); throw stop; } };
  await assert.rejects(readWithEngineV2(supabase, 'ws-codex', { sourceRef: 'source://fireflies/x' }), (err) => err === stop);
  assert.ok(seen.length > 0, 'the read reached the database');
  assert.deepEqual([...new Set(seen)], ['ws-codex']);
  assert.equal(currentWorkspace(), null, 'nothing leaks out of the read');
});
