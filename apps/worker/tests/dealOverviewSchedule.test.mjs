// Which deals are rewritten when the account learns something (GET-1170): its open CRM deals, at
// most three, newest first; with none, the account's own deal. Closed deals are left alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDealsOf, ACCOUNT_DEAL_ID } from '../src/signals/dealOverview.mjs';

function fakeDb(tables) {
  const from = (name) => {
    const filters = [];
    const q = {
      select: () => q, order: () => q, limit: () => q,
      eq: (k, v) => { filters.push(r => r[k] === v); return q; },
      in: (k, vs) => { filters.push(r => vs.includes(r[k])); return q; },
      is: (k, v) => { filters.push(r => (r[k] ?? null) === v); return q; },
      then: (ok, bad) => Promise.resolve({ data: (tables[name] ?? []).filter(r => filters.every(f => f(r))), error: null }).then(ok, bad),
    };
    return q;
  };
  return { from };
}
const rel = (from_entity_id) => ({ workspace_id: 'w', type: 'belongs_to', to_entity_id: 'c1', from_entity_id, valid_to: null });
const deal = (id) => ({ workspace_id: 'w', id, type: 'deal' });
const status = (entity_id, value) => ({ workspace_id: 'w', entity_id, property: 'status', value, invalid_at: null });

test('open deals only, at most three', async () => {
  const db = fakeDb({
    relationships: ['d1', 'd2', 'd3', 'd4', 'd5'].map(rel),
    entities: ['d1', 'd2', 'd3', 'd4', 'd5'].map(deal),
    claims: [status('d2', 'closed_won'), status('d1', 'open')],
  });
  assert.deepEqual(await openDealsOf(db, 'w', 'c1'), ['d1', 'd3', 'd4']);
});

test('no CRM deal: the account\'s own deal', async () => {
  assert.deepEqual(await openDealsOf(fakeDb({}), 'w', 'c1'), [ACCOUNT_DEAL_ID]);
});
