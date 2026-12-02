// The SDK against the real API (every middleware, real key auth, the real rate limiter) over the
// in-memory fake database: test/fake-api.mjs. No network, no database.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Root, RootError } from '../dist/index.js';
import { startFakeApi, KEYS, ACCOUNTS, NAMES, PERSON } from './fake-api.mjs';

let api;
before(async () => { api = await startFakeApi(); });
after(async () => { await api.close(); });

const ns = (key = KEYS.admin, extra = {}) => new Root({ apiKey: key, baseUrl: api.url, maxRetries: 0, ...extra });
const fails = (status, code) => (e) => {
  assert.ok(e instanceof RootError, `not a RootError: ${e}`);
  assert.equal(e.status, status);
  assert.equal(e.code, code);
  assert.ok(e.message.includes(code));
  return true;
};

test('auth: a wrong, revoked or expired key is a typed 401; a read-only key may read but not record', async () => {
  await assert.rejects(ns('pk_not_a_key').whoami(), fails(401, 'invalid_api_key'));
  await assert.rejects(ns(KEYS.revoked).whoami(), fails(401, 'invalid_api_key'));
  await assert.rejects(ns(KEYS.expired).whoami(), (e) => fails(401, 'api_key_expired')(e) && /expired/.test(e.detail));
  const ro = ns(KEYS.readonly);
  assert.equal((await ro.whoami()).you.capability, 'read_only');
  await assert.rejects(ro.record({ focus: 'harborline.example', observations: [{ kind: 'event', property: 'interaction.call', external_id: 'ro-1' }] }), fails(403, 'read_only_key'));
  assert.equal((await ro.sql('select entity_id, name from accounts')).row_count, NAMES.length, 'SQL reads, so a read-only key may run it');
});

test('auth: no key at all is a 401 api_key_required from the API', async () => {
  const res = await fetch(`${api.url}/v2/workspace/whoami`);
  assert.equal(res.status, 401);
  assert.equal((await res.json()).error, 'api_key_required');
});

test('a workspace key reads as admin; a member key acts as its person', async () => {
  const admin = await ns().whoami();
  assert.equal(admin.you.scope, 'admin');
  assert.equal(admin.you.user_id, null);
  const member = await ns(KEYS.member).whoami();
  assert.equal(member.you.scope, 'member');
  assert.ok(member.you.user_id);
});

test('paginate walks every account across pages; a manual has_more/offset loop terminates too', async () => {
  const seen = [];
  for await (const a of ns().paginate('listAccounts', { include: 'all', limit: 3 })) seen.push(a.entity_id);
  assert.deepEqual([...seen].sort(), [...ACCOUNTS].sort());
  let offset = 0; let pages = 0; const manual = [];
  for (;;) {
    const page = await ns().listAccounts({ include: 'all', limit: 2, offset });
    manual.push(...page.accounts); pages++;
    if (!page.has_more) break;
    offset += page.accounts.length;
  }
  assert.equal(manual.length, ACCOUNTS.length);
  assert.equal(pages, 4);
});

test('unicode and emoji: search finds the account; record stores them unchanged', async () => {
  const found = await ns().listAccounts({ include: 'all', search: 'Ørsted' });
  assert.deepEqual(found.accounts.map((a) => a.name), ['Ørsted Café ☕']);
  const text = `Café ☕ 🚀 ${'Ω'.repeat(5000)}`;
  const r = await ns().record({ focus: 'harborline.example', observations: [{ kind: 'event', property: 'interaction.call', value: { summary: text }, source: 'sdk-e2e', external_id: 'e2e-unicode' }] });
  assert.equal(r.recorded, 1);
  assert.equal(r.entity_id, ACCOUNTS[0]);
  const stored = api.db.tables.observations.find((o) => o.external_id === 'e2e-unicode');
  assert.equal(stored.value.summary, text);
});

test('path ids: an email and a LinkedIn URL (slashes) reach the route as one id', async () => {
  const p = await ns().getPerson('rowan@harborline.example');
  assert.equal(p.person.entity_id, PERSON);
  await assert.rejects(ns().getAccount('https://www.linkedin.com/company/harbor line/'), fails(404, 'entity_not_found'));
  const byDomain = await ns().getAccount('harborline.example');
  assert.equal(byDomain.entity_id, ACCOUNTS[0]);
});

test('a filter the route does not know is a typed 400 with what it supports', async () => {
  await assert.rejects(ns().request('GET', '/v2/accounts', { query: { colour: 'blue' } }), (e) => fails(400, 'unknown_query_param')(e) && e.body.supported.includes('search'));
});

test('sql: columns, rows, row_count, truncated, ms; a refused query is a typed sql_rejected', async () => {
  const out = await ns().sql({ query: 'select entity_id, name from accounts', limit: 3 });
  assert.deepEqual(out.columns, ['entity_id', 'name']);
  assert.equal(out.rows.length, 3);
  assert.equal(out.row_count, 3);
  assert.equal(out.truncated, true);
  assert.equal(typeof out.ms, 'number');
  await assert.rejects(ns().sql('delete from accounts'), (e) => fails(400, 'sql_rejected')(e) && e.detail.length > 0);
  await assert.rejects(ns().sql({ query: 'select 1', limit: 0 }), fails(400, 'invalid_limit'));
});

test('the real rate limiter: past 600 calls a minute the SDK gets a typed 429 with Retry-After', async () => {
  const hits = Array.from({ length: 600 }, () => fetch(`${api.url}/v2/not-a-route`, { headers: { authorization: `Bearer ${KEYS.ratelimit}` } }).then((r) => r.arrayBuffer()));
  await Promise.all(hits);
  await assert.rejects(ns(KEYS.ratelimit).whoami(), (e) => fails(429, 'rate_limited')(e) && e.retryAfter > 0 && e.retryAfter <= 60);
  // With retries on, a Retry-After beyond maxRetryDelayMs is not slept on.
  const started = Date.now();
  await assert.rejects(ns(KEYS.ratelimit, { maxRetries: 2, maxRetryDelayMs: 1_000 }).whoami(), fails(429, 'rate_limited'));
  assert.ok(Date.now() - started < 2_000);
});

test('self-host behind a proxy at /api: the SDK works with the prefixed base URL', async () => {
  const target = new URL(api.url);
  const proxy = http.createServer((req, res) => {
    if (!req.url.startsWith('/api/')) { res.writeHead(404, { 'content-type': 'text/html' }); return res.end('<html>the web app</html>'); }
    const up = http.request({ host: target.hostname, port: target.port, path: req.url.slice(4), method: req.method, headers: req.headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    req.pipe(up);
  });
  await new Promise((r) => proxy.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${proxy.address().port}`;
  try {
    const viaProxy = new Root({ apiKey: KEYS.admin, baseUrl: `${base}/api/`, maxRetries: 0 });
    assert.equal((await viaProxy.whoami()).you.scope, 'admin');
    assert.equal((await viaProxy.record({ focus: 'fernpoint.example', observations: [{ kind: 'state', property: 'job_title', value: 'CTO', external_id: 'proxy-1', source: 'sdk-e2e' }] })).recorded, 1);
    // Forgetting the prefix reaches the web app, which answers HTML: a clear error, not a string.
    const wrong = new Root({ apiKey: KEYS.admin, baseUrl: base, maxRetries: 0 });
    await assert.rejects(wrong.whoami(), (e) => e instanceof RootError && e.status === 404);
  } finally {
    proxy.closeAllConnections(); await new Promise((r) => proxy.close(r));
  }
});
