// Code Mode's route (GET-1636): a script's api calls loop back through the real /v2 routes with
// the caller's key, so scope and metering are the API's own. A fake /v2 upstream stands in.
//
// Run: node --test apps/api/tests/codeModeRoute.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import express from 'express';
import { makeCodeV2Router } from '../src/routes/v2/code.mjs';

const seen = [];
let upstream, app, base;

before(async () => {
  upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      const url = new URL(req.url, 'http://x');
      seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body: body ? JSON.parse(body) : null });
      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/v2/deals') return res.end(JSON.stringify({ deals: [{ id: 'd1', amount: 5 }, { id: 'd2', amount: 7 }], has_more: false }));
      if (url.pathname === '/v2/sql' && body.includes('users')) { res.statusCode = 400; return res.end(JSON.stringify({ error: 'sql_rejected', detail: '"users" is not one of the views you can read' })); }
      if (url.pathname === '/v2/sql') return res.end(JSON.stringify({ columns: ['n'], rows: [[3]], row_count: 1, truncated: false, ms: 2 }));
      if (url.pathname.startsWith('/v2/accounts/')) { res.statusCode = 404; return res.end(JSON.stringify({ error: 'not_found' })); }
      res.end(JSON.stringify({ ok: true }));
    });
  });
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r));
  const a = express();
  a.use(express.json());
  a.use('/v2/code', makeCodeV2Router({ baseUrl: `http://127.0.0.1:${upstream.address().port}` }));
  app = http.createServer(a);
  await new Promise((r) => app.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${app.address().port}`;
});
after(() => { upstream.close(); app.close(); });

const execute = (code, headers = {}) => fetch(`${base}/v2/code/execute`, {
  method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer pk_caller', ...headers }, body: JSON.stringify({ code }),
}).then(async (r) => ({ status: r.status, json: await r.json() }));

test('a script sums deals through the real route, carrying the caller key', async () => {
  seen.length = 0;
  const { status, json } = await execute(`const { deals } = await api.deals({ status: 'open', limit: 50 }); return deals.reduce((s, d) => s + d.amount, 0);`);
  assert.equal(status, 200);
  assert.equal(json.ok, true, json.error);
  assert.equal(json.result, 12);
  assert.equal(json.calls, 1);
  assert.equal(seen[0].path, '/v2/deals');
  assert.deepEqual(seen[0].query, { status: 'open', limit: '50' });
  assert.equal(seen[0].headers.authorization, 'Bearer pk_caller');
  assert.equal(seen[0].headers['x-root-tool'], 'execute_deals');
});

test('an upstream error is a catchable error with its reason', async () => {
  const { json } = await execute(`try { await api.account({ id: 'nobody.example' }); } catch (e) { return e.message; }`);
  assert.equal(json.result, 'account: not_found');
});

test('a script that throws still answers 200, with the error', async () => {
  const { status, json } = await execute(`throw new Error('boom')`);
  assert.equal(status, 200);
  assert.equal(json.ok, false);
  assert.match(json.error, /boom/);
});

test('empty and oversized code are refused before running', async () => {
  assert.equal((await execute('   ')).status, 400);
  assert.equal((await execute('x'.repeat(30_000))).status, 413);
});

test('GET /api returns TypeScript filtered by q', async () => {
  const r = await fetch(`${base}/v2/code/api?q=deals`).then((x) => x.json());
  assert.match(r.declarations, /declare const api/);
  assert.match(r.declarations, /deals\(/);
});

test('api.sql goes to POST /v2/sql with the caller key, so its scope and meter are the route\'s own (GET-1646)', async () => {
  seen.length = 0;
  const { json } = await execute(`const r = await api.sql({ query: 'select count(*) as n from deals', limit: 5 }); return r.rows[0][0];`);
  assert.equal(json.ok, true, json.error);
  assert.equal(json.result, 3);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].path, '/v2/sql');
  assert.deepEqual(seen[0].body, { query: 'select count(*) as n from deals', limit: 5 });
  assert.equal(seen[0].headers.authorization, 'Bearer pk_caller');
  assert.equal(seen[0].headers['x-root-tool'], 'execute_sql');
  const refused = await execute(`try { await api.sql({ query: 'select * from users' }); } catch (e) { return e.message; }`);
  assert.match(refused.json.result, /sql: sql_rejected \("users" is not one of the views/);
});
