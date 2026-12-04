// The brain's old MCP tools: none today. The harness is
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
  await createServer().connect(a);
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
const ACC = '22222222-2222-4222-8222-222222222222';

test('read_intelligence is gone: what a team knows is in Documents (GET-1131)', async () => {
  const names = (await client.listTools()).tools.map(t => t.name);
  assert.ok(!names.includes('read_intelligence'));
});
