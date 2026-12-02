// An agent builds a data model in one call (GET-1113, GET-1114, GET-1115): new objects with their
// fields, fields on existing objects, links between them. Through an API key (keyMode): only an
// admin key defines, a read-only key cannot. Run again, nothing is made twice.
//
// Run: cd apps/api && node --test tests/fieldsScaffold.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter } from '../src/routes/api/fields.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const ADMIN = '33333333-3333-4333-8333-333333333333';

/** Just enough of supabase-js for the definition tables: eq filters, select, insert. */
function fakeDb() {
  const tables = { object_definitions: [], field_definitions: [], link_definitions: [] };
  const from = (name) => {
    const rows = tables[name];
    const filters = [];
    const q = {
      select: () => q, eq: (k, v) => { filters.push([k, v]); return q; },
      insert: async (row) => { rows.push(Array.isArray(row) ? row : { ...row }); return { error: null }; },
      then: (ok, bad) => Promise.resolve({ data: rows.filter(r => filters.every(([k, v]) => r[k] === v)), error: null }).then(ok, bad),
    };
    return q;
  };
  return { tables, db: () => ({ from }) };
}

async function start({ viewerScope = 'admin', capability = 'read_write', newObjects = true } = {}) {
  const fake = fakeDb();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = WS; req.memberUserId = ADMIN; req.viewerScope = viewerScope; req.keyCapability = capability; next(); });
  app.use('/v2/fields', fieldsRouter({ db: fake.db, auth: (_q, _s, n) => n(), keyMode: true,
    newObjects, sees: async () => true, hiddenOf: async () => new Set() }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/v2/fields`;
  const post = (path, body) => fetch(url + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  const get = (path) => fetch(url + path).then(async r => ({ status: r.status, body: await r.json() }));
  return { fake, post, get, close: () => server.close() };
}

const LAUNCH_OPS = {
  objects: [
    { label: 'Rocket', plural: 'Rockets', icon: 'target', fields: [
      { label: 'Serial number', type: 'text' },
      { label: 'Status', type: 'select', options: ['Active', 'Testing', 'Retired'] },
      { label: 'Reusable', type: 'boolean' },
    ] },
    { label: 'Launch', icon: 'calendar', fields: [{ label: 'Launch date', type: 'date' }, { label: 'Name', type: 'text' }] },
  ],
  fields: [{ object: 'companies', label: 'Launch contract value', type: 'currency', filled_by: 'ai', description: 'What they said the contract is worth.' }],
  links: [
    { from: 'Rocket', to: 'company', label: 'Manufacturer', inverse_label: 'Rockets', cardinality: 'one' },
    { from: 'launches', to: 'rockets', label: 'Rocket', cardinality: 'one' },
  ],
};

test('one call builds objects, their fields, fields on a built-in, and links', async (t) => {
  const app = await start();
  t.after(app.close);
  const r = await app.post('/scaffold', LAUNCH_OPS);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.made.objects.map(o => [o.key, o.plural]), [['rocket', 'Rockets'], ['launch', 'Launches']]);
  assert.deepEqual(r.body.made.fields.map(f => `${f.object}.${f.label}`), [
    'rocket.Serial number', 'rocket.Status', 'rocket.Reusable', 'launch.Launch date', 'company.Launch contract value',
  ]);
  // Every record of a custom object already has a Name.
  assert.deepEqual(r.body.skipped, [{ kind: 'field', object: 'launch', name: 'Name', reason: 'exists' }]);
  assert.deepEqual(r.body.made.links.map(l => [l.from_object, l.to_object, l.label]), [['rocket', 'company', 'Manufacturer'], ['launch', 'rocket', 'Rocket']]);
  assert.equal(app.fake.tables.field_definitions.find(f => f.label === 'Launch contract value').filled_by, 'ai');
  assert.deepEqual(r.body.errors, []);

  const model = await app.get('/');
  assert.ok(model.body.object_list.some(o => o.key === 'rocket' && o.fields.some(f => f.label === 'Status')));
  assert.equal(model.body.is_admin, true);
});

test('run again, nothing is made twice', async (t) => {
  const app = await start();
  t.after(app.close);
  await app.post('/scaffold', LAUNCH_OPS);
  const again = await app.post('/scaffold', LAUNCH_OPS);
  assert.equal(again.status, 200);
  assert.deepEqual(again.body.made, { objects: [], fields: [], links: [] });
  assert.equal(app.fake.tables.object_definitions.length, 2);
  assert.equal(app.fake.tables.field_definitions.length, 5);
  assert.equal(app.fake.tables.link_definitions.length, 2);
});

test('an unknown object is an error, the rest still goes in', async (t) => {
  const app = await start();
  t.after(app.close);
  const r = await app.post('/scaffold', { fields: [{ object: 'spaceships', label: 'Fuel', type: 'number' }, { object: 'deal', label: 'Budget confirmed', type: 'boolean' }] });
  assert.deepEqual(r.body.errors, [{ kind: 'field', name: 'Fuel', error: 'bad_object' }]);
  assert.deepEqual(r.body.made.fields.map(f => f.key), ['budget_confirmed']);
});

test('only an admin key defines the model', async (t) => {
  const member = await start({ viewerScope: 'member' });
  t.after(member.close);
  assert.equal((await member.post('/scaffold', LAUNCH_OPS)).status, 403);
  assert.equal((await member.get('/')).body.is_admin, false);
});

test('relation, lookup and rollup fields: a relation is a link, the others read through it', async (t) => {
  const app = await start();
  t.after(app.close);
  const r = await app.post('/scaffold', {
    objects: [{ label: 'Product', fields: [
      { label: 'Price', type: 'currency' },
      { label: 'Company', type: 'relation', to: 'companies', inverse_label: 'Products', cardinality: 'one' },
      { label: 'Company industry', type: 'lookup', link: 'Company', field: 'Industry' },
    ] }],
    fields: [
      { object: 'company', label: 'Product value', type: 'rollup', link: 'Products', fn: 'sum', field: 'Price' },
      { object: 'company', label: 'Product count', type: 'rollup', link: 'Products', fn: 'count' },
      { object: 'company', label: 'Bad', type: 'rollup', link: 'Products', fn: 'sum', field: 'Name' },
    ],
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.made.links.map(l => [l.from_object, l.to_object, l.label]), [['product', 'company', 'Company']]);
  assert.deepEqual(r.body.made.fields.map(f => `${f.object}.${f.key}:${f.type}`), [
    'product.price:currency', 'product.company_industry:lookup', 'company.product_value:rollup', 'company.product_count:rollup',
  ]);
  assert.deepEqual(r.body.errors, [{ kind: 'field', object: 'company', name: 'Bad', error: 'not_a_number' }]);
  const lookup = app.fake.tables.field_definitions.find(f => f.key === 'company_industry');
  assert.equal(lookup.edit_policy, 'read_only');
  assert.deepEqual({ ...lookup.config, link: undefined }, { link: undefined, dir: 'out', to: 'company', many: false, field: 'industry', fn: null, result_type: 'text', property: 'industry', options: [] });
  assert.equal(app.fake.tables.field_definitions.find(f => f.key === 'product_value').config.property, 'field.price');
});

// New objects are off (2026-11-11): a workspace adds fields and relationships to the objects it has.
test('new objects off: no object is made, fields on existing objects still are', async (t) => {
  const app = await start({ newObjects: false });
  t.after(app.close);
  const r = await app.post('/scaffold', LAUNCH_OPS);
  assert.deepEqual(r.body.made.objects, []);
  assert.deepEqual(r.body.errors.filter(e => e.kind === 'object').map(e => [e.name, e.error]),
    [['Rocket', 'new_objects_off'], ['Launch', 'new_objects_off']]);
  assert.deepEqual(r.body.made.fields.map(f => `${f.object}.${f.label}`), ['company.Launch contract value']);
  assert.equal(app.fake.tables.object_definitions.length, 0);

  const direct = await app.post('/objects', { label: 'Rocket' });
  assert.equal(direct.status, 403);
  assert.equal(direct.body.error, 'new_objects_off');

  const model = await app.get('/');
  assert.equal(model.body.can_add_objects, false);
});

test('new objects off: a link between objects that exist is still made', async (t) => {
  const app = await start({ newObjects: false });
  t.after(app.close);
  const r = await app.post('/scaffold', { links: [{ from: 'deal', to: 'company', label: 'Partner', cardinality: 'one' }] });
  assert.deepEqual(r.body.made.links.map(l => [l.from_object, l.to_object, l.label]), [['deal', 'company', 'Partner']]);
  assert.deepEqual(r.body.errors, []);
});
