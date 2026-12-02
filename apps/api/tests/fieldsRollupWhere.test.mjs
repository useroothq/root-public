// A rollup counts or sums only some linked records (GET-1234): `where` { field, in } on its config,
// e.g. only refunds whose Status is Refunded. Kept in the field's config, no migration. Invented names.
//
// Run: cd apps/api && node --test tests/fieldsRollupWhere.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter } from '../src/routes/api/fields.mjs';
import { computedConfig, rollupWhere, passesWhere, fieldPatch, normalizeField } from '../src/lib/fieldRegistry.mjs';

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

const where = { field: 'status', property: 'field.status', in: ['Refunded'] };
const tables = {
  object_definitions: [{ workspace_id: WS, key: 'refund', label: 'Refund', plural: 'Refunds', archived_at: null }],
  link_definitions: [{ workspace_id: WS, key: 'refund_company', from_object: 'refund', to_object: 'company', label: 'Company', inverse_label: 'Refunds', cardinality: 'one', archived_at: null }],
  field_definitions: [
    field('refund', 'amount', 'Amount', 'currency'),
    field('refund', 'status', 'Status', 'select', { options: ['Open', 'Refunded', 'Declined'] }),
    field('company', 'refunded_total', 'Refunded total', 'rollup', { config: { link: 'refund_company', dir: 'in', many: true, fn: 'sum', property: 'field.amount', result_type: 'currency', where } }),
    field('company', 'refunded_count', 'Refunded count', 'rollup', { config: { link: 'refund_company', dir: 'in', many: true, fn: 'count', property: null, result_type: 'number', where } }),
    field('company', 'all_count', 'All refunds', 'rollup', { config: { link: 'refund_company', dir: 'in', many: true, fn: 'count', property: null, result_type: 'number' } }),
  ],
  entities: [
    { workspace_id: WS, id: 'r1', type: 'record', object: 'refund', status: 'active' },
    { workspace_id: WS, id: 'r2', type: 'record', object: 'refund', status: 'active' },
    { workspace_id: WS, id: 'r3', type: 'record', object: 'refund', status: 'active' },
    { workspace_id: WS, id: 'c1', type: 'company', object: null, status: 'active' },
  ],
  claims: [
    claim('r1', 'field.amount', 100), claim('r1', 'field.status', 'Refunded'),
    claim('r2', 'field.amount', 40), claim('r2', 'field.status', 'Open'),
    claim('r3', 'field.amount', 25), claim('r3', 'field.status', 'Refunded'),
  ],
  relationships: [link('r1', 'c1', 'link:refund_company', '2026-11-01'), link('r2', 'c1', 'link:refund_company', '2026-11-02'), link('r3', 'c1', 'link:refund_company', '2026-11-03')],
};

test('only the linked records whose Status is Refunded are summed and counted', async (t) => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = WS; req.memberUserId = 'u1'; req.viewerScope = 'admin'; next(); });
  app.use('/v2/fields', fieldsRouter({ db: fakeDb(tables), auth: (_q, _s, n) => n(), keyMode: true, sees: async () => true, hiddenOf: async () => new Set() }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  t.after(() => server.close());
  const { values } = await fetch(`http://127.0.0.1:${server.address().port}/v2/fields/values/read`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids: ['c1'] }),
  }).then(r => r.json());
  assert.equal(values.c1.refunded_total, 125);
  assert.equal(values.c1.refunded_count, 2);
  assert.equal(values.c1.all_count, 3, 'without a condition every linked record counts');
});

const ctx = {
  links: [{ key: 'refund_company', from_object: 'refund', to_object: 'company', label: 'Company', inverse_label: 'Refunds', cardinality: 'one' }],
  fieldsOf: (o) => (o === 'refund' ? [
    { key: 'name', label: 'Name', type: 'text', standard: true },
    { key: 'amount', label: 'Amount', type: 'currency' },
    { key: 'status', label: 'Status', type: 'select', options: ['Open', 'Refunded', 'Declined'] },
  ] : []),
};

test('a rollup made with where keeps it, by label and any case', () => {
  const { config, error } = computedConfig('company', 'rollup', { link: 'Refunds', fn: 'sum', field: 'Amount', where: { field: 'Status', in: ['refunded'] } }, ctx);
  assert.equal(error, undefined);
  assert.deepEqual(config.where, { field: 'status', property: 'field.status', in: ['Refunded'] });
  const plain = computedConfig('company', 'rollup', { link: 'Refunds', fn: 'count' }, ctx);
  assert.equal(plain.config.where, undefined);
});

test('a bad where is refused: not a select, not an option, no values', () => {
  assert.equal(computedConfig('company', 'rollup', { link: 'Refunds', fn: 'count', where: { field: 'Amount', in: ['1'] } }, ctx).error, 'bad_where');
  assert.equal(computedConfig('company', 'rollup', { link: 'Refunds', fn: 'count', where: { field: 'Status', in: ['Lost'] } }, ctx).error, 'bad_where');
  assert.equal(computedConfig('company', 'rollup', { link: 'Refunds', fn: 'count', where: { field: 'Status', in: [] } }, ctx).error, 'bad_where');
  assert.equal(rollupWhere(null).where, null);
});

test('the scaffold path (normalizeField) carries where', () => {
  const { field } = normalizeField({ object: 'company', label: 'Refunded', type: 'rollup', link: 'Refunds', fn: 'count', where: { field: 'status', in: ['Refunded', 'Declined'] } }, new Set(), new Set(['company', 'refund']), ctx);
  assert.deepEqual(field.config.where.in, ['Refunded', 'Declined']);
});

test('PATCH sets and clears where inside the config, keeping the rest', () => {
  const current = { type: 'rollup', config: { link: 'refund_company', dir: 'in', to: 'refund', fn: 'count' } };
  const set = fieldPatch({ where: { field: 'status', in: ['Open'] } }, current, ctx);
  assert.deepEqual(set.patch.config, { ...current.config, where: { field: 'status', property: 'field.status', in: ['Open'] } });
  const cleared = fieldPatch({ where: null }, { ...current, config: set.patch.config }, ctx);
  assert.deepEqual(cleared.patch.config, current.config);
  assert.equal(fieldPatch({ where: { field: 'status', in: ['Nope'] } }, current, ctx).error, 'bad_where');
  assert.equal(fieldPatch({ where: { field: 'status', in: ['Open'] } }, { type: 'number' }, ctx).patch.config, undefined, 'only rollups take where');
});

test('a label can be changed through PATCH', () => {
  assert.deepEqual(fieldPatch({ label: ' Cost per lead ' }, { type: 'currency' }).patch, { label: 'Cost per lead' });
});

test('passesWhere matches select and multi-select values, any case', () => {
  assert.equal(passesWhere(null, 'x'), true);
  assert.equal(passesWhere(where, 'refunded'), true);
  assert.equal(passesWhere(where, 'Open'), false);
  assert.equal(passesWhere(where, ['Open', 'Refunded']), true);
  assert.equal(passesWhere(where, null), false);
});
