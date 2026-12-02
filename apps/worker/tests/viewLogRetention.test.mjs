// Retention for the Views log (GET-1220): 180 days, bounded batches, quiet before the migration.
//
// Run: cd apps/worker && node --test tests/viewLogRetention.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runViewLogRetention, RETAIN_DAYS } from '../src/workers/viewLogRetention.mjs';

const fake = (answers) => {
  const calls = [];
  return { calls, rpc(name, args) { calls.push({ name, args }); return Promise.resolve(answers.shift() ?? { data: 0, error: null }); } };
};

test('keeps 180 days and loops until a batch comes back short', async () => {
  assert.equal(RETAIN_DAYS, 180);
  const sb = fake([{ data: 20_000, error: null }, { data: 20_000, error: null }, { data: 7, error: null }]);
  const out = await runViewLogRetention({ supabase: sb });
  assert.equal(out.deleted, 40_007);
  assert.equal(sb.calls.length, 3);
  assert.deepEqual(sb.calls[0], { name: 'prune_view_log', args: { p_retain_days: 180, p_batch: 20_000 } });
});

test('before the migration: nothing pruned, nothing thrown', async () => {
  const sb = fake([{ data: null, error: { code: '42883', message: 'function public.prune_view_log does not exist' } }]);
  assert.deepEqual(await runViewLogRetention({ supabase: sb }), { deleted: 0, skipped: 'not_migrated' });
});

test('any other failure throws', async () => {
  const sb = fake([{ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }]);
  await assert.rejects(runViewLogRetention({ supabase: sb }), /prune_view_log/);
});
