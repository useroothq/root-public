// Code Mode (api_search and execute) was retired in favour of sql and metrics.
// Neither tool is listed in any toolset, and calling either returns the upgrade pointer to sql/metrics.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

let api;
let client;
let allClient;
const calls = [];

before(async () => {
  api = http.createServer((req, res) => {
    calls.push({ method: req.method, path: req.url });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise((r) => api.listen(0, '127.0.0.1', r));
  process.env.ROOT_API_URL = `http://127.0.0.1:${api.address().port}`;
  process.env.ROOT_API_KEY = 'pk_test';

  const { createServer } = await import('../src/server.js');
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer().connect(a);
  client = new Client({ name: 'test', version: '0' });
  await client.connect(b);

  const [a2, b2] = InMemoryTransport.createLinkedPair();
  await createServer({ toolset: 'all' }).connect(a2);
  allClient = new Client({ name: 'test-all', version: '0' });
  await allClient.connect(b2);
});

after(async () => { await client?.close(); await allClient?.close(); api?.close(); });

test('api_search and execute are retired from both default and all toolsets', async () => {
  const core = (await client.listTools()).tools.map((t) => t.name);
  const all = (await allClient.listTools()).tools.map((t) => t.name);
  assert.ok(!core.includes('api_search') && !core.includes('execute'));
  assert.ok(!all.includes('api_search') && !all.includes('execute'));
});

test('calling retired api_search or execute points to sql or metrics without hitting the API', async () => {
  calls.length = 0;
  for (const name of ['api_search', 'execute']) {
    const out = await client.callTool({ name, arguments: {} });
    const text = out.content.map((c) => c.text).join('\n');
    assert.equal(out.isError, true);
    assert.match(text, /was removed from Root/);
    assert.match(text, /sql or metrics/);
  }
  assert.equal(calls.length, 0);
});
