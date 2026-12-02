// A new record with its values in one call (GET-1234): POST /records/:object { name, values }.
// Values go through the same checks as PUT /values (the field exists, a person may edit it, the
// value fits); a bad one makes no record. "Record created" fires after the values are written.
//
// Run: cd apps/api && node --test tests/fieldsCreateWithValues.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter } from '../src/routes/api/fields.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';

function fakeDb() {
  let n = 0;
  const tables = {
    object_definitions: [{ workspace_id: WS, key: 'campaign', label: 'Campaign', plural: 'Campaigns', archived_at: null }],
    field_definitions: [
      { workspace_id: WS, object: 'campaign', key: 'cost_per_lead', label: 'Cost per lead', type: 'currency', archived_at: null },
      { workspace_id: WS, object: 'campaign', key: 'status', label: 'Status', type: 'select', options: ['Live', 'Paused'], archived_at: null },
      { workspace_id: WS, object: 'campaign', key: 'ai_summary', label: 'AI summary', type: 'text', edit_policy: 'ai_only', archived_at: null },
      { workspace_id: WS, object: 'campaign', key: 'leads', label: 'Leads', type: 'rollup', config: { link: 'x', fn: 'count' }, archived_at: null },
    ],
    link_definitions: [], entities: [],
  };
  const from = (name) => {
    const rows = (tables[name] ??= []);
    const filters = [];
    let inserted = null; let single = false;
    const q = {
      select: () => q, eq: (k, v) => { filters.push([k, v]); return q; }, order: () => q, is: () => q,
      insert: (row) => { inserted = [].concat(row).map(r => ({ id: `e${++n}`, created_at: '2026-11-09', ...r })); rows.push(...inserted); return q; },
      single: () => { single = true; return q; },
      then: (ok, bad) => {
        const data = inserted ?? rows.filter(r => filters.every(([k, v]) => r[k] === v));
        return Promise.resolve({ data: single ? data[0] : data, error: null }).then(ok, bad);
      },
    };
    return q;
  };
  return { tables, db: () => ({ from }) };
}

async function start() {
  const fake = fakeDb();
  const log = [];
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = WS; req.internalUserId = USER; next(); });
  const yes = async () => true;
  app.use('/v2/fields', fieldsRouter({
    db: fake.db, auth: (_q, _s, n) => n(), roles: { member: yes, admin: yes, writer: yes },
    sees: yes, hiddenOf: async () => new Set(),
    writeValue: async (w) => { log.push(['write', w.property, w.value]); },
    onRecordEvent: (_ws, e) => { log.push(['event', e.kind, e.entityId]); },
  }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const url = `http://127.0.0.1:${server.address().port}/v2/fields`;
  const post = (path, body) => fetch(url + path + '?workspaceId=' + WS, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json() }));
  return { fake, log, post, close: () => server.close() };
}

test('values sent with the name are saved, and the trigger fires after them', async (t) => {
  const app = await start();
  t.after(app.close);
  const r = await app.post('/records/campaign', { name: 'Spring push', values: { cost_per_lead: 13.38, status: 'live' } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.deepEqual(r.body.record.values, { cost_per_lead: 13.38, status: 'Live' });
  await new Promise(res => setImmediate(res));
  assert.deepEqual(app.log, [
    ['write', 'name', 'Spring push'],
    ['write', 'field.cost_per_lead', 13.38],
    ['write', 'field.status', 'Live'],
    ['event', 'record_created', r.body.record.id],
  ]);
});

test('a name alone still works', async (t) => {
  const app = await start();
  t.after(app.close);
  const r = await app.post('/records/campaign', { name: 'Autumn' });
  assert.equal(r.status, 201);
  assert.deepEqual(r.body.record.values, {});
});

test('a value that does not fit makes no record', async (t) => {
  const app = await start();
  t.after(app.close);
  for (const [values, error] of [
    [{ cost_per_lead: 'lots' }, 'not_a_number'],
    [{ status: 'Gone' }, 'not_an_option'],
    [{ nope: 1 }, 'field_not_found'],
    [{ ai_summary: 'x' }, 'not_editable'],
    [{ leads: 3 }, 'not_editable'],
  ]) {
    const r = await app.post('/records/campaign', { name: 'Bad', values });
    assert.equal(r.status, 400, JSON.stringify(values));
    assert.equal(r.body.error, error);
  }
  assert.equal((await app.post('/records/campaign', { name: 'Bad', values: [1] })).status, 400);
  assert.equal(app.fake.tables.entities.length, 0);
  assert.equal(app.log.length, 0);
});
