// Custom data model 1 (GET-1113): a workspace's fields on Company, Person and Deal. The registry
// says which fields exist; a value is a claim (`field.<key>`), written by a person through an
// observation and pinned.
//
// Run: cd apps/api && node --test tests/fieldRegistry.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import {
  FIELD_TYPES, STANDARD_FIELDS, normalizeField, coerceValue, fieldKeyFor, propertyOf, mergeFields,
} from '../src/lib/fieldRegistry.mjs';
import { fieldsRouter } from '../src/routes/api/fields.mjs';

const WS = 'ws-1';

test('the standard fields of each object are listed, and identity fields are read-only', () => {
  for (const object of ['company', 'person', 'deal']) assert.ok(STANDARD_FIELDS[object].length > 0, object);
  const byKey = (o, k) => STANDARD_FIELDS[o].find(f => f.key === k);
  assert.equal(byKey('company', 'name').edit_policy, 'read_only');
  assert.equal(byKey('company', 'domain').edit_policy, 'read_only');
  assert.equal(byKey('person', 'email').edit_policy, 'read_only');
  assert.equal(byKey('person', 'job_title').edit_policy, 'editable');
  for (const fields of Object.values(STANDARD_FIELDS)) {
    for (const f of fields) assert.ok(FIELD_TYPES.includes(f.type), `${f.key} has a known type`);
  }
});

test('a new field needs a label and a known type; its key comes from the label', () => {
  assert.equal(normalizeField({ object: 'deal', label: '', type: 'text' }).error, 'label_required');
  assert.equal(normalizeField({ object: 'deal', label: 'Product line', type: 'blob' }).error, 'bad_type');
  assert.equal(normalizeField({ object: 'invoice', label: 'X', type: 'text' }).error, 'bad_object');
  const { field } = normalizeField({ object: 'deal', label: 'Product line', type: 'select', options: ['Core', ' Core ', 'Add-on', ''] });
  assert.equal(field.key, 'product_line');
  assert.deepEqual(field.options, ['Core', 'Add-on']);
  assert.equal(field.filled_by, 'person');
  assert.equal(field.edit_policy, 'editable');
  assert.equal(normalizeField({ object: 'deal', label: 'Stage', type: 'select', options: [] }).error, 'options_required');
});

test('a key never collides with a standard field or one already taken', () => {
  assert.equal(fieldKeyFor('Industry', 'company'), 'industry_2');
  assert.equal(fieldKeyFor('Champion', 'deal', new Set(['champion'])), 'champion_2');
  assert.match(fieldKeyFor('2024 budget', 'deal'), /^[a-z][a-z0-9_]{1,39}$/);
  assert.equal(propertyOf('product_line'), 'field.product_line');
});

test('values are checked against the field type', () => {
  assert.deepEqual(coerceValue({ type: 'number' }, '1,200'), { value: 1200 });
  assert.equal(coerceValue({ type: 'number' }, 'lots').error, 'not_a_number');
  assert.deepEqual(coerceValue({ type: 'boolean' }, 'true'), { value: true });
  assert.deepEqual(coerceValue({ type: 'date' }, '2026-11-03'), { value: '2026-11-03' });
  assert.equal(coerceValue({ type: 'date' }, 'soon').error, 'not_a_date');
  assert.deepEqual(coerceValue({ type: 'url' }, 'acme.example'), { value: 'https://acme.example' });
  assert.equal(coerceValue({ type: 'url' }, 'not a url').error, 'not_a_url');
  assert.deepEqual(coerceValue({ type: 'select', options: ['Core', 'Add-on'] }, 'Core'), { value: 'Core' });
  assert.equal(coerceValue({ type: 'select', options: ['Core'] }, 'Other').error, 'not_an_option');
  assert.deepEqual(coerceValue({ type: 'multi_select', options: ['A', 'B'] }, ['B', 'A', 'B']), { value: ['B', 'A'] });
  assert.deepEqual(coerceValue({ type: 'text' }, '  hi  '), { value: 'hi' });
  // Empty clears the value.
  assert.deepEqual(coerceValue({ type: 'text' }, ''), { value: null });
  assert.deepEqual(coerceValue({ type: 'number' }, null), { value: null });
});

test('the merged list puts standard fields first and leaves archived ones out unless asked', () => {
  const rows = [
    { object: 'deal', key: 'champion', label: 'Champion', type: 'text', position: 2 },
    { object: 'deal', key: 'product_line', label: 'Product line', type: 'text', position: 1 },
    { object: 'deal', key: 'old', label: 'Old', type: 'text', archived_at: '2026-11-01' },
    { object: 'company', key: 'segment', label: 'Segment', type: 'text' },
  ];
  const deal = mergeFields('deal', rows);
  assert.deepEqual(deal.filter(f => !f.standard).map(f => f.key), ['product_line', 'champion']);
  assert.ok(deal[0].standard);
  assert.ok(mergeFields('deal', rows, { archived: true }).some(f => f.key === 'old'));
});

// ---- the API ----

function fakeDb({ fields = [], entities = [], claims = [], objects = [], links = [] } = {}) {
  const tables = { field_definitions: fields, entities, claims, object_definitions: objects, link_definitions: links };
  return () => ({
    from(table) {
      const filters = [];
      const store = tables[table];
      const source = () => store;
      const match = (r) => filters.every(([op, k, v]) =>
        op === 'eq' ? r[k] === v : op === 'in' ? v.includes(r[k]) : op === 'like' ? String(r[k]).startsWith(v.replace('%', '')) : op === 'is' ? (r[k] ?? null) === v : true);
      const q = {
        select() { return q; }, order() { return q; },
        eq(k, v) { filters.push(['eq', k, v]); return q; },
        in(k, v) { filters.push(['in', k, v]); return q; },
        like(k, v) { filters.push(['like', k, v]); return q; },
        is(k, v) { filters.push(['is', k, v]); return q; },
        maybeSingle() { return Promise.resolve({ data: source().find(match) ?? null, error: null }); },
        // The values read pages through its rows (PostgREST caps a read at 1,000).
        range(from, to) { return Promise.resolve({ data: source().filter(match).slice(from, to + 1), error: null }); },
        then(resolve) { resolve({ data: source().filter(match), error: null }); },
        async insert(row) {
          if (store.some(f => f.workspace_id === row.workspace_id && f.object === row.object && f.key === row.key)) return { error: { code: '23505' } };
          store.push(row); return { error: null };
        },
        update(patch) {
          const conds = [];
          const u = {
            eq(k, v) { conds.push([k, v]); return u; },
            then(resolve) { for (const r of store) if (conds.every(([k, v]) => r[k] === v)) Object.assign(r, patch); resolve({ error: null }); },
          };
          return u;
        },
      };
      return q;
    },
  });
}

async function startApp({ admin = true, writer = true, ...data } = {}) {
  const writes = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = 'u-1'; next(); });
  app.use('/api/fields', fieldsRouter({ newObjects: true,
    db: fakeDb(data), auth: (_req, _res, next) => next(),
    roles: { member: async () => true, admin: async () => admin, writer: async () => writer },
    sees: async () => true,
    hiddenOf: async () => new Set(),
    bookOf: async () => null,
    writeValue: async (args) => { writes.push(args); },
  }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/fields`;
  const call = async (method, path, body) => {
    const r = await fetch(`${base}${path}${path.includes('?') ? '&' : '?'}workspaceId=${WS}`, {
      method, headers: { 'Content-Type': 'application/json' }, body: body ? JSON.stringify({ workspaceId: WS, ...body }) : undefined,
    });
    return { status: r.status, body: await r.json() };
  };
  return { call, writes, fields: data.fields, close: () => new Promise((r) => server.close(r)) };
}

test('members read every object\'s fields, standard and custom', async () => {
  const app = await startApp({ admin: false, fields: [{ workspace_id: WS, object: 'deal', key: 'champion', label: 'Champion', type: 'text' }] });
  try {
    const { status, body } = await app.call('GET', '');
    assert.equal(status, 200);
    assert.equal(body.is_admin, false);
    assert.ok(body.objects.company.some(f => f.key === 'name' && f.standard));
    assert.ok(body.objects.deal.some(f => f.key === 'champion' && !f.standard));
  } finally { await app.close(); }
});

test('only an admin adds, changes or archives a field', async () => {
  const fields = [];
  const member = await startApp({ admin: false, fields });
  try {
    assert.equal((await member.call('POST', '', { object: 'deal', label: 'Champion', type: 'text' })).status, 403);
    assert.equal(fields.length, 0);
  } finally { await member.close(); }

  const app = await startApp({ fields });
  try {
    const made = await app.call('POST', '', { object: 'deal', label: 'Champion', type: 'text', description: 'Who sells us inside.' });
    assert.equal(made.status, 201);
    assert.equal(made.body.field.key, 'champion');
    assert.equal(fields[0].created_by, 'u-1');
    assert.equal((await app.call('POST', '', { object: 'deal', label: 'Bad', type: 'blob' })).status, 400);

    const changed = await app.call('PATCH', '/deal/champion', { label: 'Champion name', type: 'number' });
    assert.equal(changed.status, 200);
    assert.equal(fields[0].label, 'Champion name');
    assert.equal(fields[0].type, 'text', 'the type of a field never changes under its values');

    assert.equal((await app.call('PATCH', '/company/name', { label: 'X' })).status, 404, 'a standard field is not in the registry');
    assert.equal((await app.call('DELETE', '/deal/champion')).status, 200);
    assert.ok(fields[0].archived_at, 'archived, not deleted');
  } finally { await app.close(); }
});

test('values for a page of records come back by entity, unwrapped', async () => {
  const app = await startApp({
    fields: [{ workspace_id: WS, object: 'company', key: 'segment', label: 'Segment', type: 'text' }],
    claims: [
      { workspace_id: WS, entity_id: 'e1', property: 'field.segment', value: { value: 'Mid-market' }, invalid_at: null },
      { workspace_id: WS, entity_id: 'e2', property: 'field.segment', value: 'SMB', invalid_at: null },
      { workspace_id: WS, entity_id: 'e2', property: 'field.gone', value: 'x', invalid_at: '2026-11-01' },
      { workspace_id: 'other', entity_id: 'e1', property: 'field.segment', value: 'Leak', invalid_at: null },
    ],
  });
  try {
    const { status, body } = await app.call('POST', '/values/read', { ids: ['e1', 'e2'] });
    assert.equal(status, 200);
    assert.deepEqual(body.values, { e1: { segment: 'Mid-market' }, e2: { segment: 'SMB' } });
  } finally { await app.close(); }
});

test('a person sets a value: checked, written through the writer, and refused when the policy says so', async () => {
  const fields = [
    { workspace_id: WS, object: 'company', key: 'employees_band', label: 'Band', type: 'select', options: ['1-10', '11-50'] },
    { workspace_id: WS, object: 'company', key: 'ai_score', label: 'AI score', type: 'number', edit_policy: 'ai_only' },
  ];
  const entities = [{ id: 'e1', workspace_id: WS, type: 'company' }, { id: 'p1', workspace_id: WS, type: 'person' }];
  const app = await startApp({ fields, entities });
  try {
    const ok = await app.call('PUT', '/values', { entityId: 'e1', key: 'employees_band', value: '11-50' });
    assert.equal(ok.status, 200);
    assert.deepEqual(app.writes[0], { workspaceId: WS, entityId: 'e1', property: 'field.employees_band', value: '11-50', userId: 'u-1' });

    assert.equal((await app.call('PUT', '/values', { entityId: 'e1', key: 'employees_band', value: '500+' })).status, 400);
    assert.equal((await app.call('PUT', '/values', { entityId: 'e1', key: 'ai_score', value: 3 })).status, 403);
    assert.equal((await app.call('PUT', '/values', { entityId: 'p1', key: 'employees_band', value: '1-10' })).status, 404, 'a company field is not on a person');
    assert.equal((await app.call('PUT', '/values', { entityId: 'nope', key: 'employees_band', value: '1-10' })).status, 404);
    assert.equal(app.writes.length, 1);
  } finally { await app.close(); }

  const viewer = await startApp({ fields, entities, writer: false });
  try {
    assert.equal((await viewer.call('PUT', '/values', { entityId: 'e1', key: 'employees_band', value: '1-10' })).status, 403);
  } finally { await viewer.close(); }
});

// ---- objects and links (GET-1115, GET-1114) ----
import { BUILTIN_OBJECTS, BUILTIN_LINKS, normalizeObject, normalizeLink, objectList } from '../src/lib/fieldRegistry.mjs';

test('a custom object needs a name; its key never takes a built-in one', () => {
  assert.deepEqual(BUILTIN_OBJECTS.map(o => o.key), ['company', 'person', 'deal']);
  assert.equal(normalizeObject({ label: '' }).error, 'label_required');
  const { object } = normalizeObject({ label: 'Product', plural: 'Products', icon: 'package' });
  assert.equal(object.key, 'product');
  assert.equal(object.plural, 'Products');
  assert.equal(normalizeObject({ label: 'Company' }).object.key, 'company_2');
  assert.equal(normalizeObject({ label: 'Territory' }).object.plural, 'Territories');
});

test('a link joins two objects that exist, one or many', () => {
  const known = new Set(['company', 'person', 'deal', 'product']);
  assert.equal(normalizeLink({ from_object: 'deal', to_object: 'nope', label: 'Product' }, known).error, 'bad_object');
  assert.equal(normalizeLink({ from_object: 'deal', to_object: 'product', label: '' }, known).error, 'label_required');
  const { link } = normalizeLink({ from_object: 'deal', to_object: 'product', label: 'Products', inverse_label: 'Deals', cardinality: 'many' }, known);
  assert.equal(link.key, 'deal_products');
  assert.equal(link.cardinality, 'many');
  assert.equal(normalizeLink({ from_object: 'deal', to_object: 'product', label: 'X', cardinality: 'weird' }, known).link.cardinality, 'one');
  assert.ok(BUILTIN_LINKS.some(l => l.from_object === 'person' && l.to_object === 'company'));
});

test('the object list has the built-ins first, then the workspace\'s own, each with its fields', () => {
  const list = objectList(
    [{ key: 'product', label: 'Product', plural: 'Products', icon: 'package' }, { key: 'old', label: 'Old', plural: 'Olds', archived_at: '2026-11-01' }],
    [{ object: 'product', key: 'sku', label: 'SKU', type: 'text' }],
  );
  assert.deepEqual(list.map(o => o.key), ['company', 'person', 'deal', 'product']);
  assert.equal(list[3].standard, false);
  assert.deepEqual(list[3].fields.map(f => f.key), ['name', 'sku']);
});

test('admins add an object and a link; the field list and links come back with them', async () => {
  const objects = [];
  const links = [];
  const fields = [];
  const app = await startApp({ fields, objects, links });
  try {
    assert.equal((await app.call('POST', '/objects', { label: 'Product', plural: 'Products' })).status, 201);
    assert.equal(objects[0].key, 'product');
    assert.equal((await app.call('POST', '', { object: 'product', label: 'SKU', type: 'text' })).status, 201, 'a field on the new object');
    assert.equal((await app.call('POST', '', { object: 'ghost', label: 'X', type: 'text' })).status, 400);
    const made = await app.call('POST', '/links', { from_object: 'deal', to_object: 'product', label: 'Products', inverse_label: 'Deals', cardinality: 'many' });
    assert.equal(made.status, 201);
    const { body } = await app.call('GET', '');
    assert.ok(body.object_list.some(o => o.key === 'product' && o.fields.some(f => f.key === 'sku')));
    assert.ok(body.links.some(l => l.key === 'deal_products'));
    assert.ok(body.links.some(l => l.standard));
    assert.equal((await app.call('DELETE', '/objects/company')).status, 404, 'a built-in object stays');
    assert.equal((await app.call('DELETE', '/objects/product')).status, 200);
    assert.ok(objects[0].archived_at);
  } finally { await app.close(); }
});

// ---- records of custom objects and links between records (GET-1115, GET-1114) ----
import { objectOfEntity, recordName, linkType, checkLink, displayName } from '../src/lib/fieldRegistry.mjs';

test('an entity is its type, a record is its own object', () => {
  assert.equal(objectOfEntity({ type: 'company' }), 'company');
  assert.equal(objectOfEntity({ type: 'record', object: 'product' }), 'product');
  assert.equal(objectOfEntity({ type: 'record' }), null);
  assert.equal(objectOfEntity(null), null);
});

test('a record needs a name, trimmed and capped', () => {
  assert.deepEqual(recordName('  Starter   plan '), { name: 'Starter plan' });
  assert.deepEqual(recordName(''), { error: 'name_required' });
  assert.deepEqual(recordName(42), { error: 'name_required' });
  assert.equal(recordName('x'.repeat(300)).name.length, 200);
});

test('a link joins the two objects it names, never a record to itself', () => {
  const link = { key: 'deal_products', from_object: 'deal', to_object: 'product', cardinality: 'many', standard: false };
  const deal = { id: 'd1', type: 'deal' };
  const product = { id: 'p1', type: 'record', object: 'product' };
  assert.equal(linkType('deal_products'), 'link:deal_products');
  assert.equal(checkLink(link, deal, product), null);
  assert.equal(checkLink(link, product, deal), 'wrong_object');
  assert.equal(checkLink(link, deal, { id: 'c1', type: 'company' }), 'wrong_object');
  assert.equal(checkLink({ ...link, to_object: 'deal' }, deal, deal), 'same_record');
  assert.equal(checkLink({ ...link, archived_at: '2026-11-04' }, deal, product), 'link_not_found');
  assert.equal(checkLink({ ...link, standard: true }, deal, product), 'link_not_found');
  assert.equal(checkLink(undefined, deal, product), 'link_not_found');
  assert.equal(checkLink(link, null, product), 'not_found');
});

test('a linked person reads by first and last name, anything else by its name', () => {
  assert.equal(displayName('person', { first_name: 'Mara', last_name: 'Fenwick' }), 'Mara Fenwick');
  assert.equal(displayName('person', { name: 'Theo Lind' }), 'Theo Lind');
  assert.equal(displayName('company', { name: 'Acme' }), 'Acme');
  assert.equal(displayName('record', {}), '');
});

// ---- lookups and rollups (GET-1113, GET-1114) ----
import { computeValue } from '../src/lib/fieldRegistry.mjs';

test('a lookup through one link is one value, through many a list', () => {
  assert.equal(computeValue({ fn: null, many: false }, ['SaaS', 'Retail']), 'SaaS');
  assert.deepEqual(computeValue({ fn: null, many: true }, ['SaaS', null, 'Retail', 'SaaS']), ['SaaS', 'Retail']);
  assert.equal(computeValue({ fn: null, many: true }, [null]), null);
});

test('a rollup counts, sums, averages and picks across the linked records', () => {
  assert.equal(computeValue({ fn: 'count' }, [1, null, 3]), 3);
  assert.equal(computeValue({ fn: 'sum', result_type: 'currency' }, [100, '250', null]), 350);
  assert.equal(computeValue({ fn: 'avg', result_type: 'number' }, [1, 2]), 1.5);
  assert.equal(computeValue({ fn: 'max', result_type: 'date' }, ['2026-01-02', '2026-03-01']), '2026-03-01');
  assert.equal(computeValue({ fn: 'min', result_type: 'number' }, [5, '2']), 2);
  assert.equal(computeValue({ fn: 'latest' }, ['newest', 'older']), 'newest');
  assert.equal(computeValue({ fn: 'sum', result_type: 'number' }, []), null);
});

// ---- Email and Phone fields (GET-1217) ----

test('email and phone are field types an admin can add, on a built-in or a custom object', () => {
  assert.ok(FIELD_TYPES.includes('email'));
  assert.ok(FIELD_TYPES.includes('phone'));
  const objects = new Set([...['company', 'person', 'deal'], 'vendor']);
  const { field: email } = normalizeField({ object: 'vendor', label: 'Billing email', type: 'email' }, new Set(), objects);
  assert.equal(email.type, 'email');
  assert.deepEqual(email.options, []);
  const { field: phone } = normalizeField({ object: 'person', label: 'Mobile', type: 'phone' });
  assert.equal(phone.type, 'phone');
});

test('an email is checked on save; a phone number is stored one way', () => {
  assert.deepEqual(coerceValue({ type: 'email' }, ' Ops@Harborline.EXAMPLE '), { value: 'Ops@harborline.example' });
  assert.equal(coerceValue({ type: 'email' }, 'ops@harborline').error, 'not_an_email');
  assert.equal(coerceValue({ type: 'email' }, 'not an email').error, 'not_an_email');
  assert.deepEqual(coerceValue({ type: 'email' }, ''), { value: null }, 'empty still clears');
  assert.deepEqual(coerceValue({ type: 'phone' }, '+44 20 7946 0958'), { value: '+442079460958' });
  assert.equal(coerceValue({ type: 'phone' }, 'call the front desk').error, 'not_a_phone');
});

test('a custom object with Email and Phone fields refuses a malformed email and keeps a good one', async () => {
  const fields = [
    { workspace_id: WS, object: 'vendor', key: 'billing_email', label: 'Billing email', type: 'email' },
    { workspace_id: WS, object: 'vendor', key: 'support_line', label: 'Support line', type: 'phone' },
  ];
  const entities = [{ id: 'r1', workspace_id: WS, type: 'record', object: 'vendor' }];
  const objects = [{ workspace_id: WS, key: 'vendor', label: 'Vendor', plural: 'Vendors' }];
  const app = await startApp({ fields, entities, objects });
  try {
    const bad = await app.call('PUT', '/values', { entityId: 'r1', key: 'billing_email', value: 'billing@fernpoint' });
    assert.equal(bad.status, 400);
    assert.equal(bad.body.error, 'not_an_email');
    assert.equal(app.writes.length, 0, 'nothing written');

    const ok = await app.call('PUT', '/values', { entityId: 'r1', key: 'billing_email', value: 'Billing@Fernpoint.example' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.value, 'Billing@fernpoint.example');
    const phone = await app.call('PUT', '/values', { entityId: 'r1', key: 'support_line', value: '(415) 555-0123' });
    assert.equal(phone.status, 200);
    assert.deepEqual(app.writes.map(w => [w.property, w.value]), [['field.billing_email', 'Billing@fernpoint.example'], ['field.support_line', '+14155550123']]);
  } finally { await app.close(); }
});
