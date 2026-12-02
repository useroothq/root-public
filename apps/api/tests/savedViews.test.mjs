// Saved views (GET-1167): a workspace view is everyone's, a private one only its owner's; a
// read-only member saves only private ones; archiving hides a view and keeps it.
//
// Run: cd apps/api && node --test tests/savedViews.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter } from '../src/routes/api/fields.mjs';

const WS = 'ws1';

function fakeDb() {
  const rows = [];
  let n = 0;
  const from = () => {
    const filters = [];
    let mode = 'select';
    let payload = null;
    let single = false;
    const run = () => {
      if (mode === 'insert') {
        const r = { id: `v${++n}`, position: 0, created_at: new Date(Date.now() + n).toISOString(), archived_at: null, icon: null, ...payload };
        rows.push(r);
        return r;
      }
      const hit = rows.filter(r => filters.every(([k, v]) => (r[k] ?? null) === v));
      if (mode === 'update') for (const r of hit) Object.assign(r, payload);
      return single ? hit[0] ?? null : hit;
    };
    const q = {
      select: () => q, order: () => q,
      eq: (k, v) => { filters.push([k, v]); return q; }, is: (k, v) => { filters.push([k, v]); return q; },
      insert: (p) => { mode = 'insert'; payload = p; return q; },
      update: (p) => { mode = 'update'; payload = p; return q; },
      single: () => { single = true; return q; }, maybeSingle: () => { single = true; return q; },
      then: (ok, bad) => Promise.resolve().then(() => ({ data: mode === 'insert' ? run() : run(), error: null })).then(ok, bad),
    };
    return q;
  };
  return { rows, db: () => ({ from }) };
}

async function start() {
  const fake = fakeDb();
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = req.headers['x-user']; next(); });
  const writers = new Set(['ana']);
  app.use('/api/fields', fieldsRouter({
    db: fake.db, auth: (_q, _s, n) => n(),
    roles: { member: async () => true, admin: async () => false, writer: async (_db, _ws, u) => writers.has(u) },
  }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api/fields`;
  const call = (user, method, path, body) => fetch(`${base}${path}${path.includes('?') ? '&' : '?'}workspaceId=${WS}`, {
    method, headers: { 'content-type': 'application/json', 'x-user': user }, body: body ? JSON.stringify({ workspaceId: WS, ...body }) : undefined,
  }).then(async r => ({ status: r.status, body: await r.json() }));
  return { fake, call, close: () => server.close() };
}

test('workspace views are everyone\'s, private ones their owner\'s', async (t) => {
  const app = await start();
  t.after(app.close);
  const shared = await app.call('ana', 'POST', '/views/rocket', { name: ' Active rockets ', config: { layout: 'kanban', groupBy: 'status', sorts: [{ key: 'name', dir: 'asc' }], junk: 1 } });
  assert.equal(shared.status, 201);
  assert.equal(shared.body.view.name, 'Active rockets');
  assert.deepEqual(Object.keys(shared.body.view.config), ['layout', 'groupBy', 'sorts']);
  const mine = await app.call('ana', 'POST', '/views/rocket', { name: 'Mine', visibility: 'private', config: {} });
  assert.equal(mine.status, 201);

  assert.deepEqual((await app.call('ana', 'GET', '/views/rocket')).body.views.map(v => v.name), ['Active rockets', 'Mine']);
  assert.deepEqual((await app.call('ben', 'GET', '/views/rocket')).body.views.map(v => v.name), ['Active rockets']);
  assert.equal((await app.call('ben', 'PATCH', `/view/${mine.body.view.id}`, { name: 'x' })).status, 404);
});

test('a read-only member saves private views only, and cannot change the shared ones', async (t) => {
  const app = await start();
  t.after(app.close);
  assert.equal((await app.call('ben', 'POST', '/views/rocket', { name: 'Team', config: {} })).status, 403);
  assert.equal((await app.call('ben', 'POST', '/views/rocket', { name: 'Just me', visibility: 'private', config: {} })).status, 201);
  const shared = await app.call('ana', 'POST', '/views/rocket', { name: 'Team', config: {} });
  assert.equal((await app.call('ben', 'PATCH', `/view/${shared.body.view.id}`, { name: 'Mine now' })).status, 403);
  const renamed = await app.call('ana', 'PATCH', `/view/${shared.body.view.id}`, { name: 'Team board', config: { layout: 'list' } });
  assert.equal(renamed.body.view.name, 'Team board');
  assert.deepEqual(renamed.body.view.config, { layout: 'list' });
});

test('archiving hides a view and keeps it', async (t) => {
  const app = await start();
  t.after(app.close);
  const v = await app.call('ana', 'POST', '/views/rocket', { name: 'Old', config: {} });
  assert.equal((await app.call('ana', 'DELETE', `/view/${v.body.view.id}`)).status, 200);
  assert.equal((await app.call('ana', 'GET', '/views/rocket')).body.views.length, 0);
  assert.equal(app.fake.rows.length, 1);
  await app.call('ana', 'DELETE', `/view/${v.body.view.id}?restore=1`);
  assert.equal((await app.call('ana', 'GET', '/views/rocket')).body.views.length, 1);
});
