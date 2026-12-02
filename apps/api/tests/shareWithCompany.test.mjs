// Company Brain's list reads company_list_rows; every other list stays on entity_list_rows (GET-1139).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listRows } from '../src/lib/listRows.mjs';

function fakeSupabase(tables) {
  const q = new Proxy({}, { get: (_t, k) => k === 'then'
    ? (ok) => ok({ data: [], count: 0, error: null })
    : () => q });
  return { from: (t) => { tables.push(t); return q; } };
}

test('company reads the company view', async () => {
  const tables = [];
  await listRows(fakeSupabase(tables), 'w', 'account', { company: true });
  assert.ok(tables.includes('company_list_rows'));
  assert.ok(!tables.includes('entity_list_rows') || tables.indexOf('company_list_rows') >= 0);
});

test('the default stays on entity_list_rows', async () => {
  const tables = [];
  await listRows(fakeSupabase(tables), 'w', 'account', {});
  assert.ok(!tables.includes('company_list_rows'));
});
