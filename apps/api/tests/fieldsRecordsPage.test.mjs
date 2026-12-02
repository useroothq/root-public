// GET-1247: a records page is one records_page RPC (plus one records_link_inputs for lookups and
// rollups, for the page's records only), the response keeps its shape, and a database without the
// functions yet still answers through the old path, with the same paging, filters and sorts.
// Aggregates are one records_aggregate RPC. Invented names only.
//
// Run: cd apps/api && node --test tests/fieldsRecordsPage.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter } from '../src/routes/api/fields.mjs';

const WS = 'ws-1';

/** supabase-js as far as these reads go, counting every table read and every rpc. */
function fakeDb(tables, rpcs = null) {
  const calls = { from: [], rpc: [] };
  const from = (name) => {
    calls.from.push(name);
    const rows = tables[name] ?? [];
    const tests = [];
    let single = false;
    let range = null;
    const q = {
      select: () => q, order: () => q, limit: () => q,
      range: (a, b) => { range = [a, b]; return q; },
      eq: (k, v) => { tests.push(r => r[k] === v); return q; },
      neq: (k, v) => { tests.push(r => r[k] !== v); return q; },
      in: (k, vs) => { tests.push(r => vs.includes(r[k])); return q; },
      is: (k, v) => { tests.push(r => (r[k] ?? null) === v); return q; },
      like: (k, p) => { const re = new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/%/g, '.*')}$`); tests.push(r => re.test(r[k])); return q; },
      maybeSingle: () => { single = true; return q; },
      then: (ok, bad) => {
        let data = rows.filter(r => tests.every(t => t(r)));
        if (range) data = data.slice(range[0], range[1] + 1);
        return Promise.resolve({ data: single ? data[0] ?? null : data, error: null }).then(ok, bad);
      },
    };
    return q;
  };
  const client = { from };
  if (rpcs) client.rpc = async (fn, args) => { calls.rpc.push({ fn, args }); return rpcs[fn] ? rpcs[fn](args) : { data: null, error: { code: 'PGRST202' } }; };
  return { db: () => client, calls };
}

const field = (object, key, label, type, extra = {}) => ({ workspace_id: WS, object, key, label, type, options: [], archived_at: null, ...extra });
const claim = (entity_id, property, value) => ({ workspace_id: WS, entity_id, property, value, invalid_at: null });

// A source with many leads, and a rollup counting them (more than one PostgREST page of them).
const LEADS = 1500;
const leadIds = Array.from({ length: LEADS }, (_, i) => `l${String(i).padStart(4, '0')}`);
const tables = {
  object_definitions: [
    { workspace_id: WS, key: 'lead', label: 'Lead', plural: 'Leads', archived_at: null },
    { workspace_id: WS, key: 'source', label: 'Source', plural: 'Sources', archived_at: null },
  ],
  link_definitions: [{ workspace_id: WS, key: 'lead_source', from_object: 'lead', to_object: 'source', label: 'Source', inverse_label: 'Leads', cardinality: 'one', archived_at: null }],
  field_definitions: [
    field('lead', 'status', 'Status', 'select', { options: ['New', 'Won'] }),
    field('lead', 'size', 'Size', 'number'),
    field('lead', 'source_name', 'Source name', 'lookup', { config: { link: 'lead_source', dir: 'out', many: false, fn: null, property: 'name', result_type: 'text' } }),
    field('source', 'lead_count', 'Leads', 'rollup', { config: { link: 'lead_source', dir: 'in', many: true, fn: 'count', property: null, result_type: 'number' } }),
    field('source', 'won_count', 'Won', 'rollup', { config: { link: 'lead_source', dir: 'in', many: true, fn: 'count', property: null, result_type: 'number', where: { field: 'status', property: 'field.status', in: ['Won'] } } }),
  ],
  entities: [
    { workspace_id: WS, id: 's1', type: 'record', object: 'source', status: 'active', created_at: '2026-10-01' },
    ...leadIds.map((id, i) => ({ workspace_id: WS, id, type: 'record', object: 'lead', status: 'active', created_at: `2026-11-01T00:${String(Math.floor(i / 60) % 60).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z` })),
  ],
  claims: [
    claim('s1', 'name', 'Harborline Ads'),
    ...leadIds.flatMap((id, i) => [claim(id, 'name', `Lead ${i}`), claim(id, 'field.status', i % 10 === 0 ? 'Won' : 'New'), claim(id, 'field.size', i)]),
  ],
  relationships: leadIds.map((id, i) => ({ workspace_id: WS, id: `r${i}`, from_entity_id: id, to_entity_id: 's1', type: 'link:lead_source', valid_from: '2026-11-01', valid_to: null })),
};

/** records_page / records_link_inputs / records_aggregate, answered from `tables` the way the SQL does. */
const rpcs = {
  records_page: (a) => {
    const ids = tables.entities.filter(e => e.object === a.p_object && e.status === 'active').map(e => e.id);
    const page = ids.slice(a.p_offset ?? 0, (a.p_offset ?? 0) + (a.p_limit ?? ids.length));
    const value = (id, p) => tables.claims.find(c => c.entity_id === id && c.property === p)?.value;
    return {
      data: {
        total: ids.length,
        records: page.map(id => ({
          id, name: value(id, 'name') ?? '', created_at: tables.entities.find(e => e.id === id).created_at, archived: false,
          values: Object.fromEntries(tables.claims.filter(c => c.entity_id === id && c.property.startsWith('field.')).map(c => [c.property.slice(6), c.value])),
          links: a.p_object === 'lead' ? { 'out:lead_source': [{ id: 's1', name: 'Harborline Ads', object: 'source' }] } : {},
        })),
      },
      error: null,
    };
  },
  records_link_inputs: (a) => ({
    data: tables.relationships.filter(r => a.p_types.includes(r.type) && (a.p_ids.includes(r.from_entity_id) || a.p_ids.includes(r.to_entity_id))).map(r => ({
      from: r.from_entity_id, to: r.to_entity_id, type: r.type, from_type: 'record', to_type: 'record',
      from_props: Object.fromEntries(tables.claims.filter(c => c.entity_id === r.from_entity_id && a.p_props.includes(c.property)).map(c => [c.property, c.value])),
      to_props: Object.fromEntries(tables.claims.filter(c => c.entity_id === r.to_entity_id && a.p_props.includes(c.property)).map(c => [c.property, c.value])),
    })),
    error: null,
  }),
  records_aggregate: () => ({ data: [{ group: 'New', label: 'New', count: 1458 }, { group: 'Won', label: 'Won', count: 163 }], error: null }),
};

async function start(fake) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = WS; req.memberUserId = 'u1'; req.viewerScope = 'admin'; next(); });
  app.use('/v2/fields', fieldsRouter({ db: fake.db, auth: (_q, _s, n) => n(), keyMode: true, sees: async () => true, hiddenOf: async () => new Set(['hidden-1']) }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/v2/fields`;
  const go = (p, init) => fetch(url + p, init).then(async r => ({ status: r.status, body: await r.json() }));
  return {
    get: (p) => go(p),
    post: (p, b) => go(p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }),
    close: () => server.close(),
  };
}

const dataReads = (calls) => calls.from.filter(t => ['entities', 'claims', 'relationships'].includes(t));

test('a page is one records_page call with the parsed query, and keeps the response shape', async (t) => {
  const fake = fakeDb(tables, rpcs);
  const app = await start(fake);
  t.after(app.close);
  const filter = encodeURIComponent(JSON.stringify([{ key: 'status', op: 'is', value: ['Won'] }]));
  const { status, body } = await app.get(`/records/lead?limit=100&offset=200&sort=size:desc&q=Lead&filter=${filter}`);
  assert.equal(status, 200);
  assert.equal(body.total, LEADS);
  assert.equal(body.limit, 100);
  assert.equal(body.offset, 200);
  assert.equal(body.records.length, 100);
  const r = body.records[0];
  assert.deepEqual(Object.keys(r).sort(), ['archived', 'created_at', 'id', 'links', 'name', 'values']);
  assert.equal(r.values.source_name, 'Harborline Ads');   // the lookup, worked out for the page
  const page = fake.calls.rpc.filter(c => c.fn === 'records_page');
  assert.equal(page.length, 1);
  assert.deepEqual(page[0].args, {
    p_workspace: WS, p_object: 'lead', p_limit: 100, p_offset: 200,
    p_sort: [{ kind: 'field', prop: 'field.size', dir: 'desc' }],
    p_filters: [{ kind: 'field', prop: 'field.status', op: 'is', values: ['won'], typed: false }],
    p_q: 'Lead', p_archived: false, p_hidden: ['hidden-1'],
  });
  const inputs = fake.calls.rpc.filter(c => c.fn === 'records_link_inputs');
  assert.equal(inputs.length, 1);
  assert.equal(inputs[0].args.p_ids.length, 100, 'lookups are read for the page only');
  assert.deepEqual(dataReads(fake.calls), [], 'no record data read table by table');
});

test('no limit still answers every record, in one call, with total', async (t) => {
  const fake = fakeDb(tables, rpcs);
  const app = await start(fake);
  t.after(app.close);
  const { body } = await app.get('/records/lead');
  assert.equal(body.records.length, LEADS);
  assert.equal(body.total, LEADS);
  assert.equal(body.limit, undefined);
  assert.equal(fake.calls.rpc.filter(c => c.fn === 'records_page').length, 1);
});

test('a rollup counts every linked record, and its "where" still applies', async (t) => {
  const fake = fakeDb(tables, rpcs);
  const app = await start(fake);
  t.after(app.close);
  const { body } = await app.get('/records/source');
  assert.equal(body.records[0].values.lead_count, LEADS);
  assert.equal(body.records[0].values.won_count, Math.ceil(LEADS / 10));
});

test('a sort on a lookup is applied by the API after the lookups are worked out', async (t) => {
  const fake = fakeDb(tables, rpcs);
  const app = await start(fake);
  t.after(app.close);
  const { body } = await app.get('/records/lead?limit=5&sort=source_name');
  assert.equal(body.records.length, 5);
  assert.equal(body.total, LEADS);
  const page = fake.calls.rpc.find(c => c.fn === 'records_page');
  assert.deepEqual(page.args.p_sort, []);
  assert.equal(page.args.p_offset, 0);
});

test('a bad query is a 400 that says what is wrong', async (t) => {
  const app = await start(fakeDb(tables, rpcs));
  t.after(app.close);
  assert.deepEqual((await app.get('/records/lead?limit=0')).body, { error: 'bad_limit' });
  assert.equal((await app.get('/records/lead?sort=nope')).body.error, 'bad_sort_key');
  assert.equal((await app.get('/records/nothing')).status, 404);
});

test('without the SQL functions the old path answers, with the same paging, filters and sorts', async (t) => {
  for (const fake of [fakeDb(tables), fakeDb(tables, {})]) {   // no rpc at all; rpc says the function is missing
    const app = await start(fake);
    const filter = encodeURIComponent(JSON.stringify([{ key: 'status', op: 'is', value: ['Won'] }]));
    const { body } = await app.get(`/records/lead?limit=3&offset=1&sort=size:desc&filter=${filter}`);
    app.close();
    assert.equal(body.total, Math.ceil(LEADS / 10));
    assert.deepEqual(body.records.map(r => r.values.size), [1480, 1470, 1460]);
    assert.equal(body.records[0].values.source_name, 'Harborline Ads');
    assert.deepEqual(body.records[0].links['out:lead_source'], [{ id: 's1', name: 'Harborline Ads', object: 'source' }]);
  }
});

test('an aggregate is one records_aggregate call', async (t) => {
  const fake = fakeDb(tables, rpcs);
  const app = await start(fake);
  t.after(app.close);
  const { status, body } = await app.post('/aggregate/lead', { group_by: 'status', metrics: [{ fn: 'count' }, { fn: 'avg', field: 'size' }], filters: [{ key: 'size', op: 'gt', value: 10 }] });
  assert.equal(status, 200);
  assert.equal(body.group_by, 'field.status');
  assert.deepEqual(body.groups, [{ group: 'New', label: 'New', count: 1458 }, { group: 'Won', label: 'Won', count: 163 }]);
  assert.deepEqual(fake.calls.rpc.map(c => c.fn), ['records_aggregate']);
  assert.deepEqual(fake.calls.rpc[0].args, {
    p_workspace: WS, p_object: 'lead', p_group: { kind: 'field', prop: 'field.status' },
    p_metrics: [{ fn: 'count' }, { fn: 'avg', prop: 'field.size', as: 'avg_size' }],
    p_filters: [{ kind: 'field', prop: 'field.size', op: 'gt', num: 10 }], p_q: null, p_archived: false, p_hidden: ['hidden-1'],
  });
  assert.deepEqual(dataReads(fake.calls), []);
});

test('without the SQL function the aggregate is worked out from the records', async (t) => {
  const app = await start(fakeDb(tables));
  t.after(app.close);
  const { body } = await app.post('/aggregate/lead', { group_by: 'link:lead_source', metrics: [{ fn: 'sum', field: 'size' }] });
  assert.deepEqual(body.groups, [{ group: 's1', label: 'Harborline Ads', count: LEADS, sum_size: (LEADS * (LEADS - 1)) / 2 }]);
  const won = await app.post('/aggregate/lead', { filters: [{ key: 'status', op: 'is', value: 'Won' }] });
  assert.deepEqual(won.body.groups, [{ group: null, label: null, count: Math.ceil(LEADS / 10) }]);
  assert.equal((await app.post('/aggregate/lead', { group_by: 'source_name' })).body.error, 'computed_not_supported');
});
