// A CSV's rows become records (GET-1186): names, values checked against their fields, a cap per call.
//
// Run: cd apps/api && node --test tests/fieldsImport.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter, IMPORT_MAX } from '../src/routes/api/fields.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';

function fakeDb() {
  let n = 0;
  const tables = {
    object_definitions: [{ workspace_id: WS, key: 'product', label: 'Product', plural: 'Products', archived_at: null }],
    field_definitions: [
      { workspace_id: WS, object: 'product', key: 'price', label: 'Price', type: 'number', archived_at: null },
      { workspace_id: WS, object: 'product', key: 'site', label: 'Site', type: 'url', archived_at: null },
    ],
    link_definitions: [], entities: [],
  };
  const from = (name) => {
    const rows = tables[name] ?? [];
    const filters = [];
    let inserted = null;
    const q = {
      select: () => q, eq: (k, v) => { filters.push([k, v]); return q; }, neq: (k, v) => { filters.push([k, v, true]); return q; }, order: () => q, is: () => q,
      insert: (row) => {
        inserted = (Array.isArray(row) ? row : [row]).map(r => ({ id: `e${++n}`, ...r }));
        rows.push(...inserted);
        return q;
      },
      then: (ok, bad) => {
        const data = inserted ?? rows.filter(r => filters.every(([k, v, not]) => (r[k] === v) !== !!not));
        return Promise.resolve({ data, count: data.length, error: null }).then(ok, bad);
      },
    };
    return q;
  };
  return { tables, db: () => ({ from }) };
}

async function start() {
  const fake = fakeDb();
  const writes = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = WS; req.internalUserId = USER; next(); });
  const yes = async () => true;
  app.use('/api/fields', fieldsRouter({
    db: fake.db, auth: (_q, _s, n) => n(), roles: { member: yes, admin: yes, writer: yes },
    sees: yes, hiddenOf: async () => new Set(), writeValue: async (w) => { writes.push(w); },
  }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/api/fields`;
  const get = (path) => fetch(url + path + (path.includes('?') ? '&' : '?') + 'workspaceId=' + WS).then(async r => ({ status: r.status, body: await r.json() }));
  const post = (path, body) => fetch(url + path + '?workspaceId=' + WS, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  return { fake, writes, get, post, close: () => server.close() };
}

test('rows become records with their names and checked values', async (t) => {
  const app = await start();
  t.after(app.close);
  const r = await app.post('/records/product/import', { rows: [
    { name: 'Widget', values: { price: '1,200', site: 'widget.com' } },
    { name: 'Gadget', values: { price: 'lots', nope: 'x' } },
    { name: '   ', values: { price: '5' } },
  ] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body, { created: 2, skipped_values: 2, ignored_rows: 1 });
  assert.equal(app.fake.tables.entities.length, 2);
  assert.ok(app.fake.tables.entities.every(e => e.type === 'record' && e.object === 'product'));
  const w = app.writes.map(x => [x.entityId, x.property, x.value]);
  assert.deepEqual(w, [
    ['e1', 'name', 'Widget'], ['e1', 'field.price', 1200], ['e1', 'field.site', 'https://widget.com'],
    ['e2', 'name', 'Gadget'],
  ]);
});

test('an unknown object, no rows, or too many rows is refused', async (t) => {
  const app = await start();
  t.after(app.close);
  assert.equal((await app.post('/records/nope/import', { rows: [{ name: 'a' }] })).status, 404);
  assert.equal((await app.post('/records/product/import', { rows: [] })).status, 400);
  const many = Array.from({ length: IMPORT_MAX + 1 }, (_, i) => ({ name: `r${i}` }));
  const r = await app.post('/records/product/import', { rows: many });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'too_many_rows');
  assert.equal(app.fake.tables.entities.length, 0);
});

test("a custom object's records are counted on the data model, archived ones left out (GET-1187)", async (t) => {
  const app = await start();
  t.after(app.close);
  await app.post('/records/product/import', { rows: [{ name: 'A' }, { name: 'B' }, { name: 'C' }] });
  app.fake.tables.entities[2].status = 'archived';
  const r = await app.get('/?counts=1');
  assert.equal(r.body.object_list.find(o => o.key === 'product').records, 2);
});
