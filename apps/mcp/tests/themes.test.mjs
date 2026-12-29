// GET-1840: search counts themes. search { themes } and search { theme } read /v2/pulse and show the
// counts Root made, with their definitions; the kinds the tool offers match core's theme keys.
//
// Run: node --test apps/mcp/tests/themes.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFileSync } from 'node:fs';

const calls = [];
let routes = {};
const server = http.createServer((req, res) => {
  req.resume();
  req.on('end', () => {
    const url = new URL(req.url, 'http://x');
    const call = { method: req.method, path: decodeURIComponent(url.pathname), query: Object.fromEntries(url.searchParams) };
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

async function search(args, r) {
  routes = r; calls.length = 0;
  const out = await client.callTool({ name: 'search', arguments: args });
  return { text: out.content.map((c) => c.text).join('\n'), isError: !!out.isError, calls: [...calls] };
}

const THEME = '33333333-3333-4333-8333-333333333333';
const DEFS = { facts: 'Current facts filed in the theme.', accounts: 'Distinct accounts behind the facts.' };

test('search { themes }: the counts, most accounts first, with the period and definitions', async () => {
  const { text, calls: sent } = await search({ themes: 'pain', since: '2026-10-01', until: '2027-01-01' }, {
    'GET /v2/pulse': () => [200, { category: 'pain', period: { since: '2026-10-01', until: '2027-01-01' }, definitions: DEFS, themes: [
      { id: THEME, category: 'pain', name: 'Setup takes longer than promised', facts: 21, accounts: 9, last_said_at: '2026-11-30T10:00:00Z' },
    ] }],
  });
  assert.deepEqual(sent[0].query, { themes: 'pain', since: '2026-10-01', until: '2027-01-01' });
  assert.match(text, /1 theme of kind pain \(from 2026-10-01 until 2027-01-01\)/);
  assert.match(text, /Setup takes longer than promised \[pain\]: 9 accounts, 21 facts, last 2026-11-30  theme 3333/);
  assert.match(text, /Accounts: Distinct accounts/);
});

test('search { theme }: one theme with its facts and accounts', async () => {
  const { text } = await search({ theme: THEME }, {
    'GET /v2/pulse': () => [200, { period: { since: null, until: null }, definitions: DEFS, theme: {
      id: THEME, category: 'competitor', name: 'Ember Desk', description: 'Every mention of Ember Desk.', accounts: 2, facts_count: 2, facts: [
        { id: 'f1', text: 'They might use the onboarding module in their CS platform.', said_at: '2026-10-01T00:00:00Z', account: { id: 'co-1', name: 'Fernpoint' } },
        { id: 'f2', text: 'Evaluating Ember Desk too.', said_at: '2026-09-01T00:00:00Z', account: null, record: null },
      ] } }],
  });
  assert.match(text, /# Ember Desk \[competitor\]/);
  assert.match(text, /2 accounts, 2 facts/);
  assert.match(text, /CS platform\. \[2026-10-01\] \(Fernpoint, co-1\)/);
  assert.match(text, /Evaluating Ember Desk too\. \[2026-09-01\]$/m);
});

test('the kinds search offers are core\'s theme keys, plus all', async () => {
  const { THEME_KINDS } = await import('../src/server.js');
  const src = readFileSync(new URL('../../../packages/core/src/themes/themes.mjs', import.meta.url), 'utf8');
  const list = (name) => JSON.parse(src.match(new RegExp(`export const ${name} = (\\[[^\\]]*\\])`))[1].replace(/'/g, '"'));
  const keys = [...new Set([...list('THEME_CATEGORIES'), ...list('THEME_TAGS')])];
  assert.deepEqual([...THEME_KINDS].sort(), ['all', ...keys].sort());
});
