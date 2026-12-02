// GET-1246: PostgREST answers at most 1,000 rows per query. pageAll reads every page, so a list of
// 4,000 records with 18 values each comes back whole instead of cut at the first 1,000 rows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pageAll } from '../src/routes/api/fields.mjs';

/** A query that behaves like PostgREST: ordered, ranged, and never more than 1,000 rows. */
function capped(rows) {
  let order = null, from = 0, to = Infinity;
  const q = {
    order: (k) => { order = k; return q; },
    range: (a, b) => { from = a; to = b; return q; },
    then: (ok, bad) => {
      const sorted = order ? [...rows].sort((x, y) => String(x[order]).localeCompare(String(y[order]))) : rows;
      return Promise.resolve({ data: sorted.slice(from, Math.min(to + 1, from + 1000)), error: null }).then(ok, bad);
    },
  };
  return q;
}

test('pageAll returns every row past the 1,000-row cap, each once', async () => {
  const rows = Array.from({ length: 3600 }, (_, i) => ({ id: String(i).padStart(5, '0'), v: i }));
  const { data, error } = await pageAll(() => capped(rows));
  assert.equal(error, null);
  assert.equal(data.length, 3600);
  assert.equal(new Set(data.map(r => r.id)).size, 3600);
});

test('pageAll stops after a short page, and passes an error through', async () => {
  const { data } = await pageAll(() => capped([{ id: 'a' }, { id: 'b' }]));
  assert.equal(data.length, 2);
  const broken = { order: () => broken, range: () => broken, then: (ok) => Promise.resolve({ data: null, error: { message: 'x' } }).then(ok) };
  const out = await pageAll(() => broken);
  assert.equal(out.data, null);
  assert.equal(out.error.message, 'x');
});
