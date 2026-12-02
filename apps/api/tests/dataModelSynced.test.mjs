// GET /api/data-model/synced (GET-1617): a workspace member reads the synced tables; anyone else is
// refused, and a workspace id is required.
//
// Run: node --test apps/api/tests/dataModelSynced.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { dataModelRouter } from '../src/routes/api/dataModel.mjs';

const WS = 'ws-1';
const TABLES = { tables: [{ provider: 'hubspot', object_type: 'deals', rows: 3, fields: 2, keys: ['amount', 'dealname'], last_fetched_at: '2026-11-27T08:00:00Z' }], runs: { hubspot: { status: 'success', started_at: '2026-11-27T08:00:00Z', finished_at: '2026-11-27T08:05:00Z' } } };

async function start({ isMember = true, list = async () => TABLES } = {}) {
  const app = express();
  app.use('/api/data-model', dataModelRouter({
    db: () => ({}), auth: (req, _res, next) => { req.internalUserId = 'u1'; next(); },
    member: async (_db, ws, user) => isMember && ws === WS && user === 'u1', list,
  }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api/data-model`;
  const get = (path) => fetch(base + path).then(async (r) => ({ status: r.status, body: await r.json() }));
  return { get, close: () => server.close() };
}

test('a member reads the synced tables', async (t) => {
  const app = await start();
  t.after(app.close);
  const r = await app.get(`/synced?workspaceId=${WS}`);
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, TABLES);
});

test('no workspace id is a 400; someone outside the workspace a 403', async (t) => {
  const app = await start({ isMember: false });
  t.after(app.close);
  assert.equal((await app.get('/synced')).status, 400);
  assert.deepEqual(await app.get(`/synced?workspaceId=${WS}`), { status: 403, body: { error: 'not_a_member' } });
});

test('a failed read is a 500, not a crash', async (t) => {
  const app = await start({ list: async () => { throw new Error('boom'); } });
  t.after(app.close);
  assert.deepEqual(await app.get(`/synced?workspaceId=${WS}`), { status: 500, body: { error: 'internal_error' } });
});

test('a member reads one page of a synced table; the query goes through as given, the core decides', async (t) => {
  let seen = null;
  const app = express();
  app.use('/api/data-model', dataModelRouter({
    db: () => ({}), auth: (req, _res, next) => { req.internalUserId = 'u1'; next(); },
    member: async () => true,
    rows: async (_db, ws, provider, objectType, query) => { seen = { ws, provider, objectType, query }; return { rows: [], total: 0 }; },
  }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const r = await fetch(`http://127.0.0.1:${server.address().port}/api/data-model/synced/hubspot/deals/rows?workspaceId=${WS}&limit=50&offset=100&q=harbor&sort=amount&dir=asc`);
  assert.equal(r.status, 200);
  assert.deepEqual(seen, { ws: WS, provider: 'hubspot', objectType: 'deals', query: { limit: '50', offset: '100', q: 'harbor', sort: 'amount', dir: 'asc' } });
});

test('the rows route asks for membership too', async (t) => {
  const app = await start({ isMember: false });
  t.after(app.close);
  assert.equal((await app.get(`/synced/hubspot/deals/rows?workspaceId=${WS}`)).status, 403);
});

test('end to end with the core: bodies are stripped from what the route answers', async (t) => {
  const { listSyncedRows } = await import('@useroothq/core');
  const props = { hs_call_title: 'Pricing review', hs_call_body: 'secret', hs_ai_summary: 'secret', hs_call_summary: 'secret' };
  const row = { workspace_id: WS, provider: 'hubspot', object_type: 'calls', external_id: 'c1', properties: props, source_updated_at: '2026-11-27T08:00:00Z', fetched_at: '2026-11-27T08:00:00Z', archived: false };
  const { fakeDb } = await import('../../worker/tests/fakeDb.mjs');
  const db = fakeDb({ crm_raw_records: [row] });
  const app = express();
  app.use('/api/data-model', dataModelRouter({ db: () => db, auth: (req, _res, next) => { req.internalUserId = 'u1'; next(); }, member: async () => true, rows: listSyncedRows }));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, r));
  t.after(() => server.close());
  const body = await (await fetch(`http://127.0.0.1:${server.address().port}/api/data-model/synced/hubspot/calls/rows?workspaceId=${WS}`)).json();
  assert.deepEqual(body.rows, [{ id: 'c1', properties: { hs_call_title: 'Pricing review' }, updated_at: '2026-11-27T08:00:00Z', archived: false }]);
  assert.deepEqual(body.keys, ['hs_call_title']);
});
