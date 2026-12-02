// Unit tests for @useroothq/sdk with a stubbed fetch: no network, no server.
// Run: npm test (builds dist first), or node --test test/ after `tsc`.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Root, RootError, OPERATIONS, isAmbiguous, DEFAULT_BASE_URL } from '../dist/index.js';

const SPEC = new URL('../../../apps/api/openapi/v2.yaml', import.meta.url);
const SCHEMA = new URL('../src/schema.ts', import.meta.url);

function stub(respond = () => ({ status: 200, body: { ok: true } })) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url: new URL(url), init, body: init.body ? JSON.parse(init.body) : undefined });
    const r = respond(url, init);
    return new Response(r.raw ?? JSON.stringify(r.body), { status: r.status, statusText: r.statusText ?? '', headers: { 'content-type': 'application/json' } });
  };
  return { calls, fetch };
}

const client = (s, extra = {}) => new Root({ apiKey: 'pk_test_123', baseUrl: 'https://ns.example/', fetch: s.fetch, ...extra });

test('GET: auth and client headers, query params serialised, empty ones dropped', async () => {
  const s = stub(() => ({ status: 200, body: { accounts: [], limit: 50, offset: 0, has_more: false } }));
  const out = await client(s).listAccounts({ last_activity_before: '30d', icp_fit: true, limit: 10, search: undefined, include: 'all' });
  assert.deepEqual(out, { accounts: [], limit: 50, offset: 0, has_more: false });
  const [c] = s.calls;
  assert.equal(c.init.method, 'GET');
  assert.equal(c.url.origin + c.url.pathname, 'https://ns.example/v2/accounts');
  assert.deepEqual(Object.fromEntries(c.url.searchParams), { last_activity_before: '30d', icp_fit: 'true', limit: '10', include: 'all' });
  assert.equal(c.init.headers.Authorization, 'Bearer pk_test_123');
  assert.equal(c.init.headers['X-Root-Client'], 'sdk');
  assert.equal(c.init.headers['X-Root-Contract'], '2');
  assert.match(c.init.headers['X-Root-Agent'], /^root-sdk-ts\//);
  assert.equal(c.init.headers['Content-Type'], undefined, 'no body, no content type');
  assert.equal(c.init.body, undefined);
});

test('path ids are URL-encoded (an email, a LinkedIn URL, an implied deal id)', async () => {
  const s = stub();
  const ns = client(s);
  await ns.getAccount('jo@harborline.example', { compress: '1' });
  await ns.getAccount('https://www.linkedin.com/in/jo-fernpoint/');
  await ns.getDeal('implied:0000-1');
  assert.equal(s.calls[0].url.pathname, '/v2/accounts/jo%40harborline.example');
  assert.equal(s.calls[0].url.searchParams.get('compress'), '1');
  assert.equal(s.calls[1].url.pathname, '/v2/accounts/https%3A%2F%2Fwww.linkedin.com%2Fin%2Fjo-fernpoint%2F');
  assert.equal(s.calls[2].url.pathname, '/v2/deals/implied%3A0000-1');
});

test('POST: JSON body and content type (context, record)', async () => {
  const s = stub(() => ({ status: 200, body: { entity_id: 'e1', recorded: 1 } }));
  const ns = client(s);
  await ns.context({ focus: 'harborline.example', intent: 'meeting_prep' });
  const r = await ns.record({ focus: 'jo@harborline.example', observations: [{ kind: 'event', property: 'interaction.call', value: { summary: 'Intro call' } }] });
  assert.equal(r.recorded, 1);
  assert.equal(s.calls[0].init.method, 'POST');
  assert.equal(s.calls[0].url.pathname, '/v2/context');
  assert.equal(s.calls[0].init.headers['Content-Type'], 'application/json');
  assert.deepEqual(s.calls[0].body, { focus: 'harborline.example', intent: 'meeting_prep' });
  assert.equal(s.calls[1].url.pathname, '/v2/observations');
  assert.equal(s.calls[1].body.observations[0].property, 'interaction.call');
});

test('a non-2xx answer throws RootError with status, code and detail', async () => {
  const s = stub(() => ({ status: 400, statusText: 'Bad Request', body: { error: 'unknown_query_param', detail: 'unsupported query param(s): colour', supported: ['search'] } }));
  await assert.rejects(client(s).listPeople({ search: 'x' }), (err) => {
    assert.ok(err instanceof RootError);
    assert.equal(err.status, 400);
    assert.equal(err.code, 'unknown_query_param');
    assert.equal(err.detail, 'unsupported query param(s): colour');
    assert.deepEqual(err.body.supported, ['search']);
    assert.match(err.message, /400.*unknown_query_param/);
    return true;
  });
});

test('a non-JSON error body still throws, with the text kept', async () => {
  const s = stub(() => ({ status: 502, statusText: 'Bad Gateway', raw: '<html>upstream</html>' }));
  await assert.rejects(client(s).whoami(), (err) => err instanceof RootError && err.status === 502 && err.code === null && err.body === '<html>upstream</html>');
});

test('isAmbiguous narrows a name that matched several records', async () => {
  const s = stub(() => ({ status: 200, body: { status: 'ambiguous', candidates: [{ entity_id: 'a' }, { entity_id: 'b' }] } }));
  const out = await client(s).getAccount('Jo');
  assert.equal(isAmbiguous(out), true);
  assert.equal(isAmbiguous({ entity_id: 'x', type: 'company', claims: {} }), false);
});

test('the key comes from options or ROOT_API_KEY; none is an error', () => {
  const s = stub();
  const saved = { key: process.env.ROOT_API_KEY, url: process.env.ROOT_API_URL };
  try {
    delete process.env.ROOT_API_KEY; delete process.env.ROOT_API_URL;
    assert.throws(() => new Root({ fetch: s.fetch }), /no API key/);
    process.env.ROOT_API_KEY = 'pk_env';
    const ns = new Root({ fetch: s.fetch });
    assert.equal(ns.baseUrl, DEFAULT_BASE_URL);
    process.env.ROOT_API_URL = 'http://localhost:3000/';
    assert.equal(new Root({ fetch: s.fetch }).baseUrl, 'http://localhost:3000');
  } finally {
    if (saved.key === undefined) delete process.env.ROOT_API_KEY; else process.env.ROOT_API_KEY = saved.key;
    if (saved.url === undefined) delete process.env.ROOT_API_URL; else process.env.ROOT_API_URL = saved.url;
  }
});

// The spec, read without a YAML parser: `  /v2/path:` then `    get:` then `      operationId: x`.
function specOperations() {
  const ops = {};
  let path = null; let method = null;
  for (const line of readFileSync(SPEC, 'utf8').split('\n')) {
    let m;
    if ((m = line.match(/^ {2}(\/v2\/\S+):\s*$/))) { path = m[1]; method = null; }
    else if (/^\S/.test(line)) { path = null; }
    else if (path && (m = line.match(/^ {4}(get|post|put|patch|delete):\s*$/))) method = m[1];
    else if (path && method && (m = line.match(/^ {6}operationId:\s*(\w+)/))) ops[m[1]] = `${method.toUpperCase()} ${path}`;
  }
  return ops;
}

test('every spec operation has a method, calling the documented method and path', async () => {
  const spec = specOperations();
  assert.ok(Object.keys(spec).length >= 20);
  assert.deepEqual(OPERATIONS, spec);
  const s = stub();
  const ns = client(s);
  for (const [name, route] of Object.entries(OPERATIONS)) {
    const [method, path] = route.split(' ');
    const hasId = path.includes('{id}');
    const args = hasId ? ['sample-id', {}] : method === 'POST' ? [{ focus: 'x', observations: [] }] : [{}];
    await ns[name](...args);
    const c = s.calls.at(-1);
    assert.equal(c.init.method, method, name);
    assert.equal(c.url.pathname, path.replace('{id}', 'sample-id'), name);
  }
});

test('src/schema.ts was generated from the spec as it is now', () => {
  const header = readFileSync(SCHEMA, 'utf8').match(/^\/\/ spec-sha256: ([0-9a-f]{64})$/m);
  assert.ok(header, 'schema.ts has no spec-sha256 header');
  const now = createHash('sha256').update(readFileSync(SPEC)).digest('hex');
  assert.equal(header[1], now, 'the spec changed since src/schema.ts was generated: run `node scripts/gen-types.mjs` in packages/sdk');
});
