// The data audit reads a whole workspace's facts (GET-1478). It must read each row once: it pages by
// "after the last id", never by offset. Offset paging made every page walk the table again, so the
// nightly audit was a third of all the database's reads.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageAll } from '../src/audit.mjs';

function fakeDb(rows) {
  const calls = [];
  const db = {
    from(table) {
      const c = { table, select: null, gt: null, range: null, limit: null, filters: [] };
      calls.push(c);
      const q = {
        select(s) { c.select = s; return q; },
        eq(k, v) { c.filters.push([k, v]); return q; },
        like() { return q; },
        order() { return q; },
        gt(k, v) { c.gt = [k, v]; return q; },
        range(a, b) { c.range = [a, b]; return q; },
        limit(n) { c.limit = n; return q; },
        then(resolve) {
          let out = rows.filter(r => c.filters.every(([k, v]) => r[k] === v)).sort((a, b) => (a.id < b.id ? -1 : 1));
          if (c.gt) out = out.filter(r => r.id > c.gt[1]);
          const n = c.limit ?? (c.range ? c.range[1] - c.range[0] + 1 : out.length);
          out = out.slice(c.range && !c.gt ? c.range[0] : 0).slice(0, n);
          resolve({ data: out.map(r => Object.fromEntries(c.select.split(',').map(s => s.trim()).map(k => [k, r[k]]))), error: null });
        },
      };
      return q;
    },
  };
  return { db, calls };
}

const id = (i) => `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`;

test('pageAll reads every row once, paging after the last id, never by offset', async () => {
  const rows = Array.from({ length: 2500 }, (_, i) => ({ id: id(i), workspace_id: 'ws', property: 'email', entity_id: `e${i}` }));
  rows.push({ id: id(9999), workspace_id: 'other', property: 'email', entity_id: 'x' });
  const { db, calls } = fakeDb(rows);
  const out = await pageAll(db, 'claims', 'entity_id, property', 'ws');
  assert.equal(out.length, 2500);
  assert.equal(new Set(out.map(r => r.entity_id)).size, 2500, 'no row twice, none missing');
  assert.equal(calls.length, 3, 'three pages of 1000');
  assert.ok(calls.every(c => !c.range || c.range[0] === 0), 'no offset paging');
  assert.equal(calls[0].gt, null);
  assert.deepEqual(calls[1].gt, ['id', id(999)]);
  assert.deepEqual(calls[2].gt, ['id', id(1999)]);
});

test('pageAll does not ask for id twice when the caller already selects it', async () => {
  const { db, calls } = fakeDb([{ id: id(1), workspace_id: 'ws', type: 'person' }]);
  const out = await pageAll(db, 'entities', 'id, type', 'ws');
  assert.equal(out.length, 1);
  assert.equal(calls[0].select.split(',').filter(s => s.trim() === 'id').length, 1);
});
