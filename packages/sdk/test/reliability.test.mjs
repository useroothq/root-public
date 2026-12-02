// What breaks for a real builder (GET-1651): retries and Retry-After, timeouts and AbortSignal,
// answers that are not JSON, redirects, base URLs, query serialisation, path ids and paging.
// Stubbed fetch where the wire does not matter; small real HTTP servers where it does (a body that
// stalls, a redirect, a proxy at /api).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Root, RootError } from '../dist/index.js';

function stub(responses) {
  const calls = [];
  const queue = [...responses];
  const fetch = async (url, init) => {
    calls.push({ url: new URL(url), init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = queue.length > 1 ? queue.shift() : queue[0];
    if (r instanceof Error) throw r;
    if (typeof r === 'function') return r(url, init);
    const headers = { 'content-type': r.type ?? 'application/json', ...(r.headers ?? {}) };
    const body = r.raw !== undefined ? r.raw : JSON.stringify(r.body ?? {});
    return new Response(r.status === 204 ? null : body, { status: r.status ?? 200, statusText: r.statusText ?? '', headers });
  };
  return { calls, fetch };
}
const client = (s, extra = {}) => new Root({ apiKey: 'pk_test_123', baseUrl: 'https://ns.example', fetch: s.fetch, ...extra });
const rateLimited = (retryAfter = '0') => ({ status: 429, body: { error: 'rate_limited' }, headers: { 'retry-after': retryAfter } });
const ok = { status: 200, body: { ok: true } };

async function serve(handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

// ── Retries ─────────────────────────────────────────────────────────────────────────────────────

test('429 is retried after Retry-After, on a read and on a write alike (the API never ran it)', async () => {
  const s = stub([rateLimited(), rateLimited(), ok]);
  assert.deepEqual(await client(s).whoami(), { ok: true });
  assert.equal(s.calls.length, 3);
  const w = stub([rateLimited(), { status: 200, body: { entity_id: 'e1', recorded: 1 } }]);
  const r = await client(w).record({ focus: 'jo@harborline.example', observations: [{ kind: 'event', property: 'interaction.call' }] });
  assert.equal(r.recorded, 1);
  assert.equal(w.calls.length, 2);
});

test('a 503/502/504 is retried on a read, and on the read-only POSTs (context, query, sql)', async () => {
  for (const status of [502, 503, 504]) {
    const s = stub([{ status, body: { error: 'access_unavailable' } }, ok]);
    await client(s, { maxRetryDelayMs: 5_000 }).listAccounts();
    assert.equal(s.calls.length, 2, `GET after ${status}`);
  }
  for (const call of [(ns) => ns.context({ focus: 'harborline.example' }), (ns) => ns.query({}), (ns) => ns.sql('select 1')]) {
    const s = stub([{ status: 503, body: { error: 'access_unavailable' }, headers: { 'retry-after': '0' } }, ok]);
    await call(client(s));
    assert.equal(s.calls.length, 2);
  }
});

test('record is not resent after a 503 unless every observation has an external_id', async () => {
  const unsafe = stub([{ status: 503, body: { error: 'access_unavailable' }, headers: { 'retry-after': '0' } }, ok]);
  await assert.rejects(client(unsafe).record({ focus: 'harborline.example', observations: [{ kind: 'event', property: 'interaction.call' }, { kind: 'state', property: 'job_title', value: 'CTO', external_id: 'x' }] }),
    (e) => e instanceof RootError && e.status === 503);
  assert.equal(unsafe.calls.length, 1, 'a write without external_id is sent once');
  const safe = stub([{ status: 503, body: { error: 'access_unavailable' }, headers: { 'retry-after': '0' } }, { status: 200, body: { entity_id: 'e', recorded: 1 } }]);
  await client(safe).record({ focus: 'harborline.example', observations: [{ kind: 'event', property: 'interaction.call', external_id: 'call-1' }] });
  assert.equal(safe.calls.length, 2, 'external_id makes the write idempotent, so it is retried');
});

test('400, 401, 402, 403, 404, 500 are never retried', async () => {
  for (const status of [400, 401, 402, 403, 404, 500]) {
    const s = stub([{ status, body: { error: 'x' } }, ok]);
    await assert.rejects(client(s).whoami(), (e) => e.status === status);
    assert.equal(s.calls.length, 1, String(status));
  }
});

test('maxRetries: 0 turns retries off; the client option and the per-call option both work', async () => {
  const s = stub([rateLimited(), ok]);
  await assert.rejects(client(s, { maxRetries: 0 }).whoami(), (e) => e.status === 429 && e.code === 'rate_limited' && e.retryAfter === 0);
  const t = stub([rateLimited(), ok]);
  await assert.rejects(client(t).request('GET', '/v2/workspace/whoami', { maxRetries: 0 }), (e) => e.status === 429);
  assert.equal(t.calls.length, 1);
});

test('a Retry-After longer than maxRetryDelayMs is not waited for: the error says how long', async () => {
  const s = stub([rateLimited('120'), ok]);
  const started = Date.now();
  await assert.rejects(client(s).whoami(), (e) => e instanceof RootError && e.status === 429 && e.retryAfter === 120);
  assert.ok(Date.now() - started < 1_000);
  assert.equal(s.calls.length, 1);
});

test('Retry-After as an HTTP date is honoured', async () => {
  const s = stub([{ ...rateLimited(new Date(Date.now() + 1_000).toUTCString()) }, ok]);
  const started = Date.now();
  await client(s).whoami();
  assert.equal(s.calls.length, 2);
  assert.ok(Date.now() - started < 3_000);
});

test('a network failure is a RootError (status 0, network_error), retried on a read', async () => {
  const s = stub([new TypeError('fetch failed'), ok]);
  assert.deepEqual(await client(s, { maxRetryDelayMs: 5_000 }).whoami(), { ok: true });
  assert.equal(s.calls.length, 2);
  const f = stub([new TypeError('fetch failed')]);
  await assert.rejects(client(f, { maxRetries: 0 }).whoami(), (e) => e instanceof RootError && e.status === 0 && e.code === 'network_error' && /fetch failed/.test(e.message));
  const down = new Root({ apiKey: 'pk_x', baseUrl: 'http://127.0.0.1:9', maxRetries: 0 });
  await assert.rejects(down.whoami(), (e) => e instanceof RootError && e.code === 'network_error');
});

// ── Timeouts and cancellation ───────────────────────────────────────────────────────────────────

test('timeoutMs covers the body: a server that sends headers and then stalls times out', async () => {
  const srv = await serve((_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.write('{"accounts": ['); });
  try {
    const ns = new Root({ apiKey: 'pk_x', baseUrl: srv.url, timeoutMs: 200, maxRetries: 0 });
    const started = Date.now();
    await assert.rejects(ns.listAccounts(), (e) => e instanceof RootError && e.status === 0 && e.code === 'timeout');
    assert.ok(Date.now() - started < 2_000, 'gave up at the timeout');
  } finally { await srv.close(); }
});

test('a slow answer within the timeout is fine; past it, it is a timeout, retried on a read', async () => {
  let n = 0;
  const srv = await serve((_req, res) => { n++; setTimeout(() => { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}'); }, n === 1 ? 400 : 10); });
  try {
    const ns = new Root({ apiKey: 'pk_x', baseUrl: srv.url, timeoutMs: 150, maxRetries: 1 });
    assert.deepEqual(await ns.whoami(), { ok: true });
    assert.equal(n, 2);
  } finally { await srv.close(); }
});

test('a caller AbortSignal cancels: rejects with its reason, not retried', async () => {
  const srv = await serve(() => { /* never answers */ });
  try {
    const ns = new Root({ apiKey: 'pk_x', baseUrl: srv.url, timeoutMs: 0 });
    const ctl = new AbortController();
    setTimeout(() => ctl.abort(new Error('user cancelled')), 50);
    await assert.rejects(ns.request('GET', '/v2/accounts', { signal: ctl.signal }), /user cancelled/);
    const typed = new AbortController();
    setTimeout(() => typed.abort(), 50);
    await assert.rejects(ns.sql('select 1', { signal: typed.signal }), (e) => e.name === 'AbortError');
  } finally { await srv.close(); }
});

// ── Answers ─────────────────────────────────────────────────────────────────────────────────────

test('a 200 that is not JSON (an HTML page) throws invalid_response instead of returning a string', async () => {
  const s = stub([{ status: 200, type: 'text/html', raw: '<!doctype html><html><body>Root</body></html>' }]);
  await assert.rejects(client(s).listAccounts(), (e) => e instanceof RootError && e.code === 'invalid_response' && /text\/html/.test(e.message));
});

test('204 and an empty 200 are null; an empty or HTML error body still throws with the status', async () => {
  assert.equal(await client(stub([{ status: 204 }])).request('DELETE', '/v2/observations/x'), null);
  assert.equal(await client(stub([{ status: 200, raw: '' }])).request('GET', '/v2/x'), null);
  await assert.rejects(client(stub([{ status: 500, raw: '', statusText: '' }])).whoami(), (e) => e.status === 500 && e.code === null && !/: $/.test(e.message));
  await assert.rejects(client(stub([{ status: 502, type: 'text/html', raw: '<html>Bad gateway</html>', statusText: 'Bad Gateway' }]), { maxRetries: 0 }).whoami(),
    (e) => e.status === 502 && e.body === '<html>Bad gateway</html>' && /Bad Gateway/.test(e.message));
});

test('a large answer parses (5 MB)', async () => {
  const rows = Array.from({ length: 40_000 }, (_, i) => [`id-${i}`, `Harborline ${i} ${'x'.repeat(100)}`]);
  const s = stub([{ status: 200, body: { columns: ['id', 'name'], rows, row_count: rows.length, truncated: false, ms: 9 } }]);
  const out = await client(s).sql({ query: 'select id, name from accounts', limit: 5000 });
  assert.equal(out.rows.length, 40_000);
});

test('a POST is not sent on across a redirect (fetch would turn it into a GET); a GET follows one', async () => {
  const seen = [];
  const srv = await serve((req, res) => {
    seen.push(`${req.method} ${req.url}`);
    if (req.url.startsWith('/old')) { res.writeHead(301, { location: req.url.replace('/old', '/new') }); return res.end(); }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"entity_id":"e","recorded":1}');
  });
  try {
    const ns = new Root({ apiKey: 'pk_x', baseUrl: `${srv.url}/old`, maxRetries: 0 });
    await assert.rejects(ns.record({ focus: 'harborline.example', observations: [{ kind: 'event', property: 'interaction.call' }] }),
      (e) => e instanceof RootError && e.code === 'redirect' && e.status === 301 && /\/new\/v2\/observations/.test(e.message));
    assert.deepEqual(seen, ['POST /old/v2/observations'], 'no silent GET to the new address');
    await ns.whoami();
    assert.deepEqual(seen.slice(1), ['GET /old/v2/workspace/whoami', 'GET /new/v2/workspace/whoami']);
  } finally { await srv.close(); }
});

// ── Base URLs, query strings, path ids ──────────────────────────────────────────────────────────

test('base URL: trailing slashes, a path prefix (a proxy at /api), http; a URL without a scheme fails early', async () => {
  for (const [base, want] of [
    ['https://ns.example', 'https://ns.example/v2/accounts'],
    ['https://ns.example///', 'https://ns.example/v2/accounts'],
    ['https://ns.example/api', 'https://ns.example/api/v2/accounts'],
    ['https://ns.example/api/', 'https://ns.example/api/v2/accounts'],
    ['http://localhost:3000', 'http://localhost:3000/v2/accounts'],
  ]) {
    const s = stub([ok]);
    const ns = new Root({ apiKey: 'pk_x', baseUrl: base, fetch: s.fetch });
    await ns.listAccounts();
    assert.equal(s.calls[0].url.href, want, base);
  }
  assert.throws(() => new Root({ apiKey: 'pk_x', baseUrl: 'api.useroothq.com' }), /not a URL.*scheme/);
  assert.throws(() => new Root({ apiKey: 'pk_x', baseUrl: 'ftp://ns.example' }), /http/);
  assert.throws(() => new Root({ apiKey: '   ' }), /no API key/);
});

test('query strings: unicode and emoji, numbers incl. 0, booleans incl. false, arrays (nulls dropped), Dates, null/undefined dropped', async () => {
  const s = stub([ok]);
  const ns = client(s);
  await ns.request('GET', '/v2/accounts', { query: { search: 'Ørsted Café ☕ 🚀', limit: 0, offset: 10, icp_fit: false, has_open_deal: true, tags: ['pricing', null, 'objection', undefined], empty: [], since: new Date('2026-11-01T00:00:00Z'), owner: null, country: undefined } });
  assert.deepEqual(Object.fromEntries(s.calls[0].url.searchParams), {
    search: 'Ørsted Café ☕ 🚀', limit: '0', offset: '10', icp_fit: 'false', has_open_deal: 'true', tags: 'pricing,objection', since: '2026-11-01T00:00:00.000Z',
  });
  assert.match(s.calls[0].url.search, /search=%C3%98rsted\+Caf%C3%A9\+%E2%98%95\+%F0%9F%9A%80/);
});

test('path ids with slashes, spaces, #, ? and unicode are encoded as one segment; an empty id is refused', async () => {
  const s = stub([ok]);
  const ns = client(s);
  await ns.getAccount('https://www.linkedin.com/company/harbor line/?x=1#y');
  await ns.getPerson('jo+tag@harborline.example');
  await ns.getDeal('implied:Ørsted/1');
  assert.equal(s.calls[0].url.pathname, '/v2/accounts/https%3A%2F%2Fwww.linkedin.com%2Fcompany%2Fharbor%20line%2F%3Fx%3D1%23y');
  assert.equal(s.calls[0].url.search, '');
  assert.equal(s.calls[1].url.pathname, '/v2/people/jo%2Btag%40harborline.example');
  assert.equal(s.calls[2].url.pathname, '/v2/deals/implied%3A%C3%98rsted%2F1');
  assert.throws(() => ns.getAccount(''), /id is required/);
});

test('a very long string and emoji survive a JSON body unchanged', async () => {
  const s = stub([{ status: 200, body: { entity_id: 'e', recorded: 1 } }]);
  const long = 'Lumen ☕ 🚀 '.repeat(20_000);
  await client(s).record({ focus: 'harborline.example', observations: [{ kind: 'event', property: 'note', value: { text: long } }] });
  assert.equal(s.calls[0].body.observations[0].value.text, long);
});

// ── Paging ──────────────────────────────────────────────────────────────────────────────────────

test('paginate walks every page, advancing by what each page held (the API may cap limit)', async () => {
  const all = Array.from({ length: 7 }, (_, i) => ({ entity_id: `a${i}` }));
  const s = stub([(url) => {
    const u = new URL(url);
    const offset = Number(u.searchParams.get('offset') ?? 0);
    const page = all.slice(offset, offset + 2);   // the server caps limit at 2 whatever was asked
    return new Response(JSON.stringify({ accounts: page, limit: 2, offset, has_more: offset + 2 < all.length }), { status: 200 });
  }]);
  const got = [];
  for await (const a of client(s).paginate('listAccounts', { include: 'all', limit: 5 })) got.push(a.entity_id);
  assert.deepEqual(got, all.map((a) => a.entity_id));
  assert.deepEqual(s.calls.map((c) => c.url.searchParams.get('offset')), ['0', '2', '4', '6']);
  assert.equal(s.calls[0].url.searchParams.get('include'), 'all');
});

test('paginate stops on an empty page even if has_more is wrongly true (no infinite loop)', async () => {
  const s = stub([{ status: 200, body: { deals: [{ id: 'd1', status: 'open', implied: false }], limit: 1, offset: 0, has_more: true } }, { status: 200, body: { deals: [], limit: 1, offset: 1, has_more: true } }]);
  const got = [];
  for await (const d of client(s).paginate('listDeals')) got.push(d.id);
  assert.deepEqual(got, ['d1']);
  assert.equal(s.calls.length, 2);
});
