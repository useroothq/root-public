// Code Mode on the MCP surface (GET-1636). The harness is
// tests/tools.test.mjs's: a fake API on a local port, the real server over an in-memory transport.
//
// Run: node --test apps/mcp/tests/tools.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';

const calls = [];
let routes = {};
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const call = { method: req.method, path: decodeURIComponent(url.pathname), query: Object.fromEntries(url.searchParams), body: body ? JSON.parse(body) : null };
    calls.push(call);
    const handler = routes[`${req.method} ${call.path}`];
    const [status, json] = handler ? handler(call) : [404, { error: 'not_mocked' }];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(json));
  });
});

let client;
before(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  process.env.ROOT_API_URL = `http://127.0.0.1:${server.address().port}`;
  process.env.ROOT_API_KEY = 'pk_test';
  const { createServer } = await import('../src/server.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const [a, b] = InMemoryTransport.createLinkedPair();
  // Off the default list since GET-1712: served with toolset=all.
  await createServer({ toolset: 'all' }).connect(a);
  client = new Client({ name: 'test', version: '0.0.0' });
  await client.connect(b);
});
after(async () => { await client?.close(); server.close(); });

async function callTool(name, args, r) {
  routes = r; calls.length = 0;
  const out = await client.callTool({ name, arguments: args });
  return { text: out.content.map((c) => c.text).join('\n'), isError: !!out.isError, calls: [...calls] };
}

const UUID = '11111111-1111-4111-8111-111111111111';

test('api_search and execute are listed with toolset=all, and not by default (GET-1712)', async () => {
  const names = (await client.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('api_search'));
  assert.ok(names.includes('execute'));
  const { createServer } = await import('../src/server.js');
  const core = Object.keys(createServer()._registeredTools);
  assert.ok(!core.includes('api_search') && !core.includes('execute'));
});

test('api_search passes q and returns the TypeScript', async () => {
  const { text, calls } = await callTool('api_search', { q: 'deals' }, {
    'GET /v2/code/api': () => [200, { declarations: 'declare const api: { deals(): Promise<object> };' }],
  });
  assert.equal(calls[0].query.q, 'deals');
  assert.match(text, /declare const api/);
});

test('execute posts the code and prints the answer with its cost', async () => {
  const { text, calls, isError } = await callTool('execute', { code: 'return 1' }, {
    'POST /v2/code/execute': () => [200, { ok: true, result: { total: 12 }, logs: ['hi'], calls: 3, ms: 40 }],
  });
  assert.equal(isError, false);
  assert.deepEqual(calls[0].body, { code: 'return 1' });
  assert.match(text, /"total": 12/);
  assert.match(text, /console:\nhi/);
  assert.match(text, /3 api calls, 40 ms/);
});

test('a failed script is an error result the agent can fix', async () => {
  const { text, isError } = await callTool('execute', { code: 'throw 1' }, {
    'POST /v2/code/execute': () => [200, { ok: false, error: 'boom', logs: [], calls: 0, ms: 1 }],
  });
  assert.equal(isError, true);
  assert.match(text, /Script failed: boom/);
});

// GET-1652: a cut answer says how big it was against the limit, so the agent knows how much to trim.
test('a cut answer says how big it was and what the limit is', async () => {
  const { text, isError } = await callTool('execute', { code: 'return rows' }, {
    'POST /v2/code/execute': () => [200, { ok: true, truncated: true, bytes: 245_760, result: '[{"id":1', logs: [], calls: 1, ms: 9 }],
  });
  assert.equal(isError, false);
  assert.match(text, /\[cut: the answer was 240 KB, over the 60 KB limit/);
});

test('execute tells the agent the in-flight cap and that api errors carry status and code', async () => {
  const tool = (await client.listTools()).tools.find((t) => t.name === 'execute');
  assert.match(tool.description, /8 at a time/);
  assert.match(tool.description, /e\.status/);
});
