// The tools against a mocked API: each call goes over a real MCP client/server pair to a local
// HTTP server standing in for api.useroothq.com, so what is checked is the request each tool
// sends (method, path, query, body) and the text the agent reads back.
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

// GET-1666: whoami says where setup stands and what to do next; a removed tool says how to update.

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

const WHO = { workspace: { name: 'Harborline' }, you: { name: 'Ana', scope: 'admin', roles: [], capability: 'read_write' } };

test('a fresh workspace: whoami names the first step and how to do it', async () => {
  const { text } = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, { ...WHO, setup: { onboarded: false }, next_steps: [
      { id: 'gtm_brain', what: 'Set up the GTM Brain', why: 'Everything reads it.', do: { tool: 'brain', args: { action: 'setup' } } },
      { id: 'connect_crm', what: 'Connect your CRM (HubSpot)', why: 'The audit reads it.', do: { open: 'https://app.example/integrations' } },
    ] }],
  });
  assert.match(text, /2 steps left\. NEXT → Set up the GTM Brain: call `brain` \{"action":"setup"\}\. Everything reads it\./);
  assert.match(text, /After that: Connect your CRM \(HubSpot\)\./);
});

test('the first audit opens the gtm-audit skill before the call', async () => {
  const { text } = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, { ...WHO, setup: { onboarded: true }, next_steps: [
      { id: 'first_audit', skill: 'system:gtm-audit', what: 'Run the GTM audit', why: 'A scorecard.', do: { tool: 'metrics', args: { kind: 'audit' } } },
    ] }],
  });
  assert.match(text, /NEXT → Run the GTM audit: open the skill first, skills \{"skill":"system:gtm-audit"\}, and follow it; it will call `metrics` \{"kind":"audit"\}\./);
});

test('a step the agent cannot do points the user at the page', async () => {
  const { text } = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, { ...WHO, setup: { onboarded: true }, next_steps: [
      { id: 'connect_crm', what: 'Connect your CRM (HubSpot)', why: 'The audit reads it.', do: { open: 'https://app.example/integrations' } },
    ] }],
  });
  assert.match(text, /ask the user to open https:\/\/app\.example\/integrations \(you can't connect it for them\)/);
});

test('a set-up workspace: no step, straight to work', async () => {
  const { text } = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, { ...WHO, setup: { onboarded: true, accounts: 40, has_icp: true }, next_steps: [] }],
  });
  assert.match(text, /Setup: done · 40 accounts · ICP set\. NEXT → ask what they want to work on; the RevOps skills/);
  assert.doesNotMatch(text, /steps? left/);
});

test('an optional Context Graph step is offered as connect now or skip (GET-1675)', async () => {
  const step = (id, what) => ({ id, what, why: 'Why.', group: 'context_graph', optional: true, do: { open: 'https://app.example/integrations' } });
  const { text } = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, { ...WHO, setup: { onboarded: true }, next_steps: [step('connect_email', 'Connect your email'), step('connect_notetaker', 'Connect your note-taker')] }],
  });
  assert.match(text, /NEXT → Connect your email: .*Ask the user: connect it now, or skip and do it later in the app/);
  assert.match(text, /After that: Connect your note-taker \(optional\)\./);
});

test('an older API without next_steps still gets the onboarded line', async () => {
  const { text } = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, { ...WHO, setup: { onboarded: false } }],
  });
  assert.match(text, /NOT onboarded yet/);
});

test('a removed tool answers with the upgrade message, and never reaches the API', async () => {
  for (const name of ['record_insight', 'get_workspace_status', 'sync_icp']) {
    const { text, isError, calls } = await callTool(name, {}, {});
    assert.equal(isError, true);
    assert.equal(calls.length, 0);
    assert.match(text, new RegExp(`\`${name}\` was removed from Root`));
    assert.match(text, /\/plugin install root@root/);
    assert.match(text, /Use .+ instead\./);
  }
});

test('removed tools are never listed; an unknown name is still an ordinary error', async () => {
  const { RETIRED_TOOLS } = await import('../src/upgradePath.js');
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const r of Object.keys(RETIRED_TOOLS)) assert.ok(!names.includes(r), `${r} is listed`);
  const out = await client.callTool({ name: 'no_such_tool', arguments: {} }).catch((e) => ({ isError: true, content: [{ text: String(e.message) }] }));
  assert.equal(out.isError, true);
  assert.match(out.content.map((c) => c.text).join(''), /not found/);
  assert.doesNotMatch(out.content.map((c) => c.text).join(''), /out of date/);
});

test('a live tool is never shadowed by the retired list', async () => {
  const { RETIRED_TOOLS } = await import('../src/upgradePath.js');
  const { OLD_TOOL_NAMES } = await import('../src/toolHints.js');
  const names = (await client.listTools()).tools.map((t) => t.name);
  for (const r of Object.keys(RETIRED_TOOLS)) {
    assert.ok(!names.includes(r));
    assert.ok(!(r in OLD_TOOL_NAMES), `${r} is a rename, not a removal`);
  }
});

// GET-1712: tools off the default list answer with what to use now, never reach the API, and never say
// the plugin is out of date; old names that fold into a listed tool just work.
test('an off-list tool points to what does the job now, and a folded name just works', async () => {
  for (const name of ['inbox', 'attention', 'records', 'activity', 'query']) {
    const { text, isError, calls } = await callTool(name, {}, {});
    assert.equal(isError, true, name);
    assert.equal(calls.length, 0, name);
    assert.match(text, new RegExp(`\`${name}\` is no longer one of Root's default tools`));
    assert.match(text, /toolset=all/);
    assert.doesNotMatch(text, /out of date/);
  }
  const retiredPlays = await callTool('plays', {}, {});
  assert.equal(retiredPlays.isError, true);
  assert.equal(retiredPlays.calls.length, 0);
  assert.match(retiredPlays.text, /`plays` was removed from Root/);
  assert.match(retiredPlays.text, /Use workflows instead/);
  const out = await callTool('get_account', { id: 'mira@harborline.example' }, {
    'GET /v2/accounts/mira@harborline.example': () => [200, { entity_id: 'e-1', type: 'person', name: 'Mira Holt', claims: {}, facts: [] }],
    'GET /v2/pulse': () => [200, { topics: [] }],
  });
  assert.equal(out.isError, false);
  assert.match(out.text, /PERSON: Mira Holt/);
  assert.equal(out.calls[0].query.intent, 'account_review');
});

test('whoami saves who they are when given a name, the company name or the website (GET-1739)', async () => {
  const { text, calls } = await callTool('whoami', { your_name: 'Ana Lopez', workspace_name: 'Harborline', website: 'harborline.example' }, {
    'POST /v2/workspace/whoami': () => [200, { ...WHO, setup: { onboarded: true }, next_steps: [] }],
  });
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), ['POST /v2/workspace/whoami']);
  assert.deepEqual(calls[0].body, { your_name: 'Ana Lopez', workspace_name: 'Harborline', website: 'harborline.example' });
  assert.match(text, /Harborline/);
  const plain = await callTool('whoami', {}, { 'GET /v2/workspace/whoami': () => [200, { ...WHO, setup: { onboarded: true }, next_steps: [] }] });
  assert.deepEqual(plain.calls.map((c) => c.method), ['GET']);
});
