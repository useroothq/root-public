// A record's notes (GET-1168): a person writes one, it reads back with who wrote it, archiving
// hides it and keeps the row. A record nobody may see answers 404.
//
// Run: cd apps/api && node --test tests/recordNotes.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { fieldsRouter } from '../src/routes/api/fields.mjs';

const WS = 'ws1';

function fakeDb(tables) {
  const from = (name) => {
    const filters = [];
    let mode = 'select';
    let payload = null;
    let single = false;
    const rows = () => (tables[name] ??= []).filter(r => filters.every(f => f(r)));
    const q = {
      select: () => q, order: () => q, limit: () => q, range: () => q,
      eq: (k, v) => { filters.push(r => r[k] === v); return q; },
      in: (k, vs) => { filters.push(r => vs.includes(r[k])); return q; },
      is: (k, v) => { filters.push(r => (r[k] ?? null) === v); return q; },
      like: (k, p) => { const re = new RegExp(`^${p.replace(/[.]/g, '\\.').replace(/%/g, '.*')}$`); filters.push(r => re.test(String(r[k] ?? ''))); return q; },
      update: (p) => { mode = 'update'; payload = p; return q; },
      upsert: async (row) => {
        const t = (tables[name] ??= []);
        const i = t.findIndex(r => r.workspace_id === row.workspace_id && r.entity_id === row.entity_id && r.property === row.property);
        if (i >= 0) t[i] = { ...t[i], ...row }; else t.push({ invalid_at: null, ...row });
        return { error: null };
      },
      maybeSingle: () => { single = true; return q; },
      then: (ok, bad) => Promise.resolve().then(() => {
        const hit = rows();
        if (mode === 'update') for (const r of hit) Object.assign(r, payload);
        return { data: single ? hit[0] ?? null : hit, error: null };
      }).then(ok, bad),
    };
    return q;
  };
  return { from };
}

async function start(hidden = new Set()) {
  const tables = {
    entities: [{ workspace_id: WS, id: 'x1', type: 'record', object: 'project', status: 'active' }],
    users: [{ id: 'ana', name: 'Ana Ortiz', email: 'ana@example.com' }],
  };
  const db = fakeDb(tables);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = 'ana'; next(); });
  app.use('/api/fields', fieldsRouter({
    db: () => db, auth: (_q, _s, n) => n(),
    roles: { member: async () => true, admin: async () => false, writer: async () => true },
    sees: async (_db, _ws, _req, id) => !hidden.has(id),
  }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api/fields`;
  const call = (method, path, body) => fetch(`${base}${path}?workspaceId=${WS}`, {
    method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify({ workspaceId: WS, ...body }) : undefined,
  }).then(async r => ({ status: r.status, body: await r.json() }));
  return { tables, call, close: () => server.close() };
}

test('a note is written, read back with its writer, and archived without being deleted', async (t) => {
  const app = await start();
  t.after(app.close);
  assert.equal((await app.call('POST', '/notes/x1', { text: '   ' })).status, 400);
  const made = await app.call('POST', '/notes/x1', { text: 'Kickoff moved to March.' });
  assert.equal(made.status, 201);
  const read = await app.call('GET', '/notes/x1');
  assert.deepEqual(read.body.notes.map(n => [n.text, n.by_name, n.mine]), [['Kickoff moved to March.', 'Ana Ortiz', true]]);
  assert.equal((await app.call('DELETE', `/notes/x1/${made.body.note.id}`)).status, 200);
  assert.equal((await app.call('GET', '/notes/x1')).body.notes.length, 0);
  assert.equal(app.tables.claims.length, 1);
  assert.ok(app.tables.claims[0].invalid_at);
});

test('a record the viewer may not see has no notes to read or write', async (t) => {
  const app = await start(new Set(['x1']));
  t.after(app.close);
  assert.equal((await app.call('GET', '/notes/x1')).status, 404);
  assert.equal((await app.call('POST', '/notes/x1', { text: 'hi' })).status, 404);
});
