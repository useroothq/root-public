// Personal contacts stay private, work contacts are shared (GET-1346). The rules live in SQL
// (supabase/migrations/2026_11_14_private_personal_contacts.sql); here: the free email list in SQL
// matches core's, the Shared flag reads the SQL answer, and Undo share keeps a record private.
//
// Run: node --test packages/core/test/privatePersonalContacts.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FREE_EMAIL_DOMAINS } from '../dist/utils/identity.js';
import { getSharedEntityIds, markEntityShared } from '../dist/db/relationship.js';

const SQL = readFileSync(new URL('../../../supabase/migrations/2026_11_14_private_personal_contacts.sql', import.meta.url), 'utf8');

test('the SQL free email list is the same as core\'s', () => {
  const body = SQL.slice(SQL.indexOf('FUNCTION public.is_free_email_domain'), SQL.indexOf('$$;', SQL.indexOf('FUNCTION public.is_free_email_domain')));
  const inSql = new Set([...body.matchAll(/'([a-z0-9.-]+\.[a-z]+)'/g)].map((m) => m[1]));
  assert.deepEqual([...inSql].sort(), [...FREE_EMAIL_DOMAINS].sort());
});

test('Friend and Network are never shared by the rules, any domain', () => {
  assert.match(SQL, /group_key IN \('friend', 'network'\)/);
  assert.match(SQL, /group_key IN \('prospect', 'customer', 'partner'\)/);
});

function claimsStub(rows) {
  const q = { eq: () => q, is: () => q, then: (r) => r({ data: rows, error: null }) };
  return { select: () => q };
}

test('Shared reads shared_entity_ids: by hand and by the rules', async () => {
  const calls = [];
  const sb = {
    rpc: (name, args) => { calls.push([name, args]); return Promise.resolve({ data: [{ entity_id: 'a' }, { entity_id: 'b' }], error: null }); },
    from: () => { throw new Error('should not read claims'); },
  };
  const ids = await getSharedEntityIds(sb, 'ws');
  assert.deepEqual([...ids].sort(), ['a', 'b']);
  assert.deepEqual(calls, [['shared_entity_ids', { p_workspace: 'ws' }]]);
});

test('before the migration, Shared falls back to the is_shared claims', async () => {
  const sb = {
    rpc: () => Promise.resolve({ data: null, error: { message: 'function shared_entity_ids does not exist' } }),
    from: () => claimsStub([{ entity_id: 'a', value: true }, { entity_id: 'b', value: false }]),
  };
  assert.deepEqual([...await getSharedEntityIds(sb, 'ws')], ['a']);
});

test('Undo share writes false, so a work contact the rules would share stays private', async () => {
  const written = [];
  const sb = {
    from: (table) => {
      const q = {
        select: () => q, eq: () => q, is: () => q, in: () => q, order: () => q, limit: () => q, maybeSingle: () => q,
        insert: (row) => { written.push([table, row]); return q; }, update: (row) => { written.push([table, row]); return q; },
        upsert: (row) => { written.push([table, row]); return q; },
        then: (r) => r({ data: [], error: null }),
      };
      return q;
    },
    rpc: () => Promise.resolve({ data: null, error: null }),
  };
  await markEntityShared(sb, 'ws', 'e1', false);
  const values = JSON.stringify(written);
  assert.match(values, /is_shared/);
  assert.match(values, /false/);
});
