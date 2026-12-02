// Lookups and rollups are worked out when records are read (GET-1113, GET-1114): through the
// relationship's live rows, from the linked records' claims; an unlinked or archived record counts
// for nothing. Invented names only.
//
// Run: cd apps/api && node --test tests/fieldsComputed.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter } from '../src/routes/api/fields.mjs';

const WS = 'ws-1';

/** supabase-js, as far as these reads go: eq, in, is, like, order, limit, select, single. */
function fakeDb(tables) {
  const from = (name) => {
    const rows = tables[name] ?? [];
    const tests = [];
    let single = false;
    const q = {
      select: () => q, order: () => q, limit: () => q, range: () => q,
      eq: (k, v) => { tests.push(r => r[k] === v); return q; },
      neq: (k, v) => { tests.push(r => r[k] !== v); return q; },
      in: (k, vs) => { tests.push(r => vs.includes(r[k])); return q; },
      is: (k, v) => { tests.push(r => (r[k] ?? null) === v); return q; },
      like: (k, p) => { const re = new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/%/g, '.*')}$`); tests.push(r => re.test(r[k])); return q; },
      maybeSingle: () => { single = true; return q; },
      then: (ok, bad) => {
        const data = rows.filter(r => tests.every(t => t(r)));
        return Promise.resolve({ data: single ? data[0] ?? null : data, error: null }).then(ok, bad);
      },
    };
    return q;
  };
  return () => ({ from });
}

const field = (object, key, label, type, extra = {}) => ({ workspace_id: WS, object, key, label, type, options: [], archived_at: null, ...extra });
const claim = (entity_id, property, value) => ({ workspace_id: WS, entity_id, property, value, invalid_at: null });
const link = (from, to, type, valid_from, valid_to = null) => ({ workspace_id: WS, from_entity_id: from, to_entity_id: to, type, valid_from, valid_to });

const tables = {
  object_definitions: [{ workspace_id: WS, key: 'product', label: 'Product', plural: 'Products', archived_at: null }],
  link_definitions: [{ workspace_id: WS, key: 'product_company', from_object: 'product', to_object: 'company', label: 'Company', inverse_label: 'Products', cardinality: 'one', archived_at: null }],
  field_definitions: [
    field('product', 'price', 'Price', 'currency'),
    field('product', 'company_industry', 'Company industry', 'lookup', { config: { link: 'product_company', dir: 'out', many: false, fn: null, property: 'industry', result_type: 'text' } }),
    field('product', 'company_name', 'Company name', 'lookup', { config: { link: 'product_company', dir: 'out', many: false, fn: null, property: 'name', result_type: 'text' } }),
    field('company', 'product_value', 'Product value', 'rollup', { config: { link: 'product_company', dir: 'in', many: true, fn: 'sum', property: 'field.price', result_type: 'currency' } }),
    field('company', 'product_count', 'Product count', 'rollup', { config: { link: 'product_company', dir: 'in', many: true, fn: 'count', property: null, result_type: 'number' } }),
  ],
  entities: [
    { workspace_id: WS, id: 'p1', type: 'record', object: 'product', status: 'active', created_at: '2026-11-01' },
    { workspace_id: WS, id: 'p2', type: 'record', object: 'product', status: 'active', created_at: '2026-11-02' },
    { workspace_id: WS, id: 'p3', type: 'record', object: 'product', status: 'archived', created_at: '2026-11-03' },
    { workspace_id: WS, id: 'c1', type: 'company', object: null, status: 'active' },
  ],
  claims: [
    claim('p1', 'name', 'Starter'), claim('p1', 'field.price', 100),
    claim('p2', 'name', 'Scale'), claim('p2', 'field.price', 250),
    claim('p3', 'name', 'Old'), claim('p3', 'field.price', 999),
    claim('c1', 'name', 'Northwind'), claim('c1', 'industry', 'Logistics'),
  ],
  relationships: [
    link('p1', 'c1', 'link:product_company', '2026-11-01'),
    link('p2', 'c1', 'link:product_company', '2026-11-02'),
    link('p3', 'c1', 'link:product_company', '2026-11-03'),                // archived product
    link('p2', 'c9', 'link:product_company', '2026-10-01', '2026-10-02'),  // closed link
  ],
};

async function start() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = WS; req.memberUserId = 'u1'; req.viewerScope = 'admin'; next(); });
  app.use('/v2/fields', fieldsRouter({ db: fakeDb(tables), auth: (_q, _s, n) => n(), keyMode: true, sees: async () => true, hiddenOf: async () => new Set() }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/v2/fields`;
  return {
    get: (p) => fetch(url + p).then(r => r.json()),
    post: (p, b) => fetch(url + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(b) }).then(r => r.json()),
    close: () => server.close(),
  };
}

test('a product reads its company through the link', async (t) => {
  const app = await start();
  t.after(app.close);
  const { records } = await app.get('/records/product');
  const p1 = records.find(r => r.id === 'p1');
  assert.equal(p1.values.price, 100);
  assert.equal(p1.values.company_industry, 'Logistics');
  assert.equal(p1.values.company_name, 'Northwind');
});

test('a company rolls up its live products, not the archived one', async (t) => {
  const app = await start();
  t.after(app.close);
  const { values } = await app.post('/values/read', { ids: ['c1'] });
  assert.equal(values.c1.product_value, 350);
  assert.equal(values.c1.product_count, 2);
});
