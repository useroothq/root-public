// A field's prompt spends the workspace's credits (GET-1165): over the line, neither a test nor a
// fill runs, and nothing asks the model.
//
// Run: cd apps/api && node --test tests/fieldFillCredits.test.mjs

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

async function start(gateOk) {
  const tables = {
    field_definitions: [{ workspace_id: WS, object: 'company', key: 'budget', label: 'Budget', type: 'currency', options: [], description: '', archived_at: null }],
    claims: [], entities: [], relationships: [],
  };
  const db = fakeDb(tables);
  let asked = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.internalUserId = 'ana'; next(); });
  app.use('/api/fields', fieldsRouter({
    db: () => db, auth: (_q, _s, n) => n(),
    roles: { member: async () => true, admin: async () => true, writer: async () => true },
    ask: async () => { asked++; return '{"value":null}'; },
    jobs: new Map(),
    creditGate: async () => (gateOk ? { ok: true } : { ok: false, status: 402, body: { error: 'over_credit_limit', message: 'Out of credits.' } }),
  }));
  const server = http.createServer(app);
  await new Promise(r => server.listen(0, r));
  const base = `http://127.0.0.1:${server.address().port}/api/fields`;
  const post = (path, body) => fetch(`${base}${path}?workspaceId=${WS}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ workspaceId: WS, ...body }),
  }).then(async r => ({ status: r.status, body: await r.json() }));
  return { post, asked: () => asked, close: () => server.close() };
}

test('over the credit line, a test and a fill answer 402 and never ask the model', async (t) => {
  const app = await start(false);
  t.after(app.close);
  const tst = await app.post('/fill/test', { object: 'company', key: 'budget' });
  assert.equal(tst.status, 402);
  assert.equal(tst.body.error, 'over_credit_limit');
  assert.equal((await app.post('/fill/run', { object: 'company', key: 'budget' })).status, 402);
  assert.equal(app.asked(), 0);
});

test('with credits, a test runs', async (t) => {
  const app = await start(true);
  t.after(app.close);
  const tst = await app.post('/fill/test', { object: 'company', key: 'budget' });
  assert.equal(tst.status, 200);
  assert.deepEqual(tst.body.results, []);   // no records with calls in this workspace
});
