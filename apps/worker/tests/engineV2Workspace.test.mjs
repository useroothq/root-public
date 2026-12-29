// GET-1753: an engine v2 read runs as its workspace's, so a Codex workspace's read goes to its runner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { currentWorkspace } from '@useroothq/core';
import { readWithEngineV2, stampInferredContactRelationships } from '../src/signals/engineV2Live.mjs';

test('the read runs inside its workspace, so the model door can route it', async () => {
  const seen = [];
  const stop = new Error('stop here');
  const supabase = { from() { seen.push(currentWorkspace()); throw stop; } };
  await assert.rejects(readWithEngineV2(supabase, 'ws-codex', { sourceRef: 'source://fireflies/x' }), (err) => err === stop);
  assert.ok(seen.length > 0, 'the read reached the database');
  assert.deepEqual([...new Set(seen)], ['ws-codex']);
  assert.equal(currentWorkspace(), null, 'nothing leaks out of the read');
});

test('stampInferredContactRelationships proposes inferred group for external contacts only without overwriting manual sets', async () => {
  const calls = [];
  const supabase = {
    from(table) {
      return {
        async upsert(rows, opts) {
          calls.push({ table, rows, opts });
          return { error: null };
        },
      };
    },
  };
  const count = await stampInferredContactRelationships(
    supabase,
    'ws-1',
    ['c-ext-1', 'c-int-1', 'c-ext-2', 'c-ext-1'],
    'partner_planning',
    new Set(['c-int-1']),
  );
  assert.equal(count, 2);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].table, 'contact_relationships');
  assert.deepEqual(calls[0].opts, { onConflict: 'workspace_id,contact_id', ignoreDuplicates: true });
  assert.deepEqual(
    calls[0].rows.map((r) => [r.contact_id, r.group_key, r.status]),
    [['c-ext-1', 'partner', 'proposed'], ['c-ext-2', 'partner', 'proposed']],
  );

  // Internal or unknown frames do not stamp contact_relationships.
  const skipped = await stampInferredContactRelationships(supabase, 'ws-1', ['c-ext-1'], 'internal', new Set());
  assert.equal(skipped, 0);
  assert.equal(calls.length, 1);
});
