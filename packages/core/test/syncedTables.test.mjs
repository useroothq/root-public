// The Data model's synced tables (GET-1617): one per (provider, object_type) in the warehouse, with
// rows, the property keys of the newest rows and the provider's last finished sync. A database
// without the warehouse tables reads as none.
//
// fakeDb ignores order(), so the seeds below are in key order: the skip scan's `limit 1` then
// returns the smallest value, as Postgres does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from '../../../apps/worker/tests/fakeDb.mjs';
import { listSyncedTables, listSyncedRows, searchTerm, BODY_KEYS, FIELD_SAMPLE, ROWS_PAGE } from '../dist/db/syncedTables.js';

const WS = 'ws-1';
const row = (object_type, id, properties, fetched_at = '2026-11-27T08:00:00Z', ws = WS) => ({
  workspace_id: ws, provider: 'hubspot', object_type, external_id: id, properties,
  source_updated_at: fetched_at, fetched_at, archived: false,
});

test('one table per object type, with rows, property keys and the last finished run', async () => {
  const db = fakeDb({
    crm_raw_records: [
      row('calls', 'c1', { hs_call_title: 'Pricing review', hs_call_duration: '1800' }),
      row('companies', 'co1', { name: 'Harborline', domain: 'harborline.example' }, '2026-11-27T09:00:00Z'),
      row('companies', 'co2', { name: 'Fernpoint', domain: 'fernpoint.example', industry: 'Health' }),
      row('deals', 'd1', { dealname: 'Harborline pilot', amount: '24000', dealstage: 'appointmentscheduled' }),
      // Another workspace's rows never show.
      row('tickets', 't1', { subject: 'x' }, '2026-11-27T08:00:00Z', 'ws-2'),
    ],
    crm_sync_runs: [
      { id: 'r-running', workspace_id: WS, provider: 'hubspot', status: 'running', started_at: '2026-11-27T10:00:00Z', finished_at: null },
      { id: 'r-done', workspace_id: WS, provider: 'hubspot', status: 'success', started_at: '2026-11-27T08:00:00Z', finished_at: '2026-11-27T08:05:00Z' },
    ],
  });
  const out = await listSyncedTables(db, WS);
  assert.deepEqual(out.tables.map((t) => [t.object_type, t.rows, t.fields]), [['calls', 1, 2], ['companies', 2, 3], ['deals', 1, 3]]);
  const companies = out.tables.find((t) => t.object_type === 'companies');
  assert.deepEqual(companies.keys, ['domain', 'industry', 'name']);
  assert.equal(companies.last_fetched_at, '2026-11-27T09:00:00Z');
  assert.equal(companies.provider, 'hubspot');
  // The running sync is not finished: the last finished one is reported.
  assert.deepEqual(out.runs, { hubspot: { status: 'success', started_at: '2026-11-27T08:00:00Z', finished_at: '2026-11-27T08:05:00Z' } });
  // Reads only, never a write.
  assert.equal(db.writes.length, 0);
});

test('no rows and no runs: no tables, no runs', async () => {
  const out = await listSyncedTables(fakeDb({ crm_raw_records: [], crm_sync_runs: [] }), WS);
  assert.deepEqual(out, { tables: [], runs: {} });
});

test('a failed first sync with no rows still reports its run', async () => {
  const out = await listSyncedTables(fakeDb({
    crm_raw_records: [],
    crm_sync_runs: [{ id: 'r1', workspace_id: WS, provider: 'hubspot', status: 'failed', started_at: '2026-11-27T08:00:00Z', finished_at: '2026-11-27T08:01:00Z' }],
  }), WS);
  assert.deepEqual(out.tables, []);
  assert.equal(out.runs.hubspot.status, 'failed');
});

test('the property keys come from the newest rows only (FIELD_SAMPLE)', async () => {
  const rows = Array.from({ length: FIELD_SAMPLE + 5 }, (_, i) => row('contacts', `p${i}`, i < FIELD_SAMPLE ? { email: 'a@harborline.example' } : { email: 'b@fernpoint.example', legacy_field: 'x' }));
  const out = await listSyncedTables(fakeDb({ crm_raw_records: rows, crm_sync_runs: [] }), WS);
  assert.equal(out.tables[0].rows, FIELD_SAMPLE + 5, 'rows counts every row');
  assert.deepEqual(out.tables[0].keys, ['email'], 'keys read from the sample');
});

for (const code of ['42P01', 'PGRST205']) {
  test(`a database without the warehouse tables (${code}) reads as none`, async () => {
    const missing = { message: 'relation does not exist', code };
    const query = () => {
      const q = new Proxy({}, { get: (_t, k) => (k === 'then' ? (res) => res({ data: null, error: missing, count: null }) : () => q) });
      return q;
    };
    const out = await listSyncedTables({ from: query }, WS);
    assert.deepEqual(out, { tables: [], runs: {} });
  });
}

test('any other error is thrown, not swallowed', async () => {
  const db = fakeDb({ crm_raw_records: [] });
  const from = db.from;
  db.from = (t) => {
    if (t !== 'crm_raw_records') return from(t);
    const q = new Proxy({}, { get: (_t, k) => (k === 'then' ? (res) => res({ data: null, error: { message: 'timeout', code: '57014' } }) : () => q) });
    return q;
  };
  await assert.rejects(() => listSyncedTables(db, WS), /synced tables: timeout/);
});

// ── listSyncedRows: one page of a synced table, read-only ───────────────────

/** A small recording stand-in that applies eq, order and range like PostgREST, and logs or/order. */
function recordingDb(rows, { error = null } = {}) {
  const log = [];
  return {
    log,
    from(table) {
      const filters = [], orders = [];
      let range = null, limit = null;
      const q = {
        select(cols, opts) { log.push({ table, select: cols, opts }); return q; },
        eq(c, v) { filters.push((r) => r[c] === v); return q; },
        gt() { return q; },
        or(expr) { log.push({ or: expr }); return q; },
        order(c, o = {}) { orders.push([c, o.ascending !== false]); log.push({ order: c }); return q; },
        limit(n) { limit = n; return q; },
        range(a, b) { range = [a, b]; return q; },
        then(res) {
          if (error) return res({ data: null, error, count: null });
          const val = (r, c) => (c.startsWith('properties->>') ? r.properties?.[c.slice(13)] : r[c]);
          let data = rows.filter((r) => filters.every((f) => f(r)));
          const count = data.length;
          data = [...data].sort((a, b) => {
            for (const [c, asc] of orders) {
              const x = val(a, c) ?? null, y = val(b, c) ?? null;
              if (x === y) continue;
              if (x === null) return 1;
              if (y === null) return -1;
              return (x < y ? -1 : 1) * (asc ? 1 : -1);
            }
            return 0;
          });
          if (range) data = data.slice(range[0], range[1] + 1);
          if (limit != null) data = data.slice(0, limit);
          return res({ data, error: null, count });
        },
      };
      return q;
    },
  };
}

const deal = (i, props = {}) => ({
  workspace_id: WS, provider: 'hubspot', object_type: 'deals', external_id: `d${String(i).padStart(3, '0')}`,
  properties: { dealname: `Deal ${String(i).padStart(3, '0')}`, amount: String(i * 100), ...props },
  source_updated_at: `2026-11-${String(1 + (i % 27)).padStart(2, '0')}T08:00:00Z`, fetched_at: '2026-11-27T08:00:00Z', archived: false,
});

test('rows page 50 at a time, with the total and the columns', async () => {
  const db = recordingDb(Array.from({ length: 120 }, (_, i) => deal(i)));
  const first = await listSyncedRows(db, WS, 'hubspot', 'deals', { sort: 'dealname', dir: 'asc' });
  assert.equal(first.rows.length, ROWS_PAGE);
  assert.equal(first.total, 120);
  assert.deepEqual(first.keys, ['amount', 'dealname']);
  assert.equal(first.rows[0].properties.dealname, 'Deal 000');
  const third = await listSyncedRows(db, WS, 'hubspot', 'deals', { sort: 'dealname', dir: 'asc', offset: 100 });
  assert.deepEqual(third.rows.map((r) => r.id), Array.from({ length: 20 }, (_, i) => `d${100 + i}`));
  // A limit is bounded either way.
  assert.equal((await listSyncedRows(db, WS, 'hubspot', 'deals', { limit: 5000 })).limit, 200);
  assert.equal((await listSyncedRows(db, WS, 'hubspot', 'deals', { limit: -3 })).limit, 1);
});

test('the sort key must be a key the rows carry; anything else sorts newest first', async () => {
  const db = recordingDb([deal(1), deal(2)]);
  const ok = await listSyncedRows(db, WS, 'hubspot', 'deals', { sort: 'amount', dir: 'desc' });
  assert.equal(ok.sort, 'amount');
  assert.ok(db.log.some((l) => l.order === 'properties->>amount'));
  for (const bad of ['amount); drop table crm_raw_records; --', 'nope', 'properties', 'hs_call_body']) {
    db.log.length = 0;
    const out = await listSyncedRows(db, WS, 'hubspot', 'deals', { sort: bad });
    assert.equal(out.sort, null, bad);
    assert.ok(db.log.every((l) => !l.order || l.order === 'source_updated_at' || l.order === 'external_id'), bad);
  }
});

test('message bodies and summaries never leave: not a column, not a value, not a sort key', async () => {
  const call = {
    workspace_id: WS, provider: 'hubspot', object_type: 'calls', external_id: 'c1', archived: false,
    source_updated_at: '2026-11-27T08:00:00Z', fetched_at: '2026-11-27T08:00:00Z',
    properties: Object.fromEntries([['hs_call_title', 'Pricing review'], ...[...BODY_KEYS].map((k) => [k, 'secret words'])]),
  };
  const db = recordingDb([call]);
  const out = await listSyncedRows(db, WS, 'hubspot', 'calls', { sort: 'hs_call_body' });
  assert.deepEqual(out.keys, ['hs_call_title']);
  assert.deepEqual(out.rows[0].properties, { hs_call_title: 'Pricing review' });
  assert.equal(out.sort, null);
  assert.ok(!JSON.stringify(out).includes('secret words'));
  // The schema editor's list leaves them out too.
  const tables = await listSyncedTables(fakeDb({ crm_raw_records: [call], crm_sync_runs: [] }), WS);
  assert.deepEqual(tables.tables[0].keys, ['hs_call_title']);
});

test('search matches name-like properties with a sanitised term', async () => {
  const db = recordingDb([deal(1)]);
  await listSyncedRows(db, WS, 'hubspot', 'deals', { q: 'Harbor),line*' });
  const or = db.log.find((l) => l.or)?.or;
  assert.ok(or.includes('properties->>dealname.ilike.*Harbor line*'));
  assert.ok(!/[()]/.test(or.replace(/properties->>/g, '')), 'no logic-tree syntax from the term');
  assert.equal(searchTerm('  a,(b)*"c%  '), 'a b c');
  assert.equal(searchTerm(42), '');
  assert.equal(searchTerm('x'.repeat(300)).length, 100);
});

test('a provider or object type that is not a plain name reads nothing', async () => {
  const db = recordingDb([deal(1)]);
  const out = await listSyncedRows(db, WS, 'hubspot', 'deals,contacts');
  assert.deepEqual(out.rows, []);
  assert.equal(db.log.length, 0);
});

for (const code of ['42P01', 'PGRST205']) {
  test(`rows of a database without the warehouse tables (${code}) read as an empty table`, async () => {
    const out = await listSyncedRows(recordingDb([], { error: { message: 'missing', code } }), WS, 'hubspot', 'deals');
    assert.deepEqual([out.rows, out.total, out.keys], [[], 0, []]);
  });
}

test('rows: any other error is thrown', async () => {
  await assert.rejects(() => listSyncedRows(recordingDb([], { error: { message: 'timeout', code: '57014' } }), WS, 'hubspot', 'deals'), /timeout/);
});
