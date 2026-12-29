// GET-1665: the reports tool on the MCP surface. Same harness as codeModeTools.test.mjs: a fake API
// on a local port, the real server over an in-memory transport.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile } from 'node:fs/promises';

const calls = [];
let routes = {};
const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => { body += c; });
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

async function callTool(name, args, r) {
  routes = r; calls.length = 0;
  const out = await client.callTool({ name, arguments: args });
  return { text: out.content.map((c) => c.text).join('\n'), isError: !!out.isError, calls: [...calls] };
}

test('metrics is listed by default, and reports is not (GET-1712)', async () => {
  const tools = (await client.listTools()).tools;
  const names = tools.map((t) => t.name);
  assert.ok(names.includes('metrics'));
  assert.ok(!names.includes('reports'));
  assert.match(tools.find((t) => t.name === 'metrics').description, /numbers and definitions only; you write any report/);
});

test('the old name reports answers exactly like metrics (GET-1712)', async () => {
  const routes = { 'GET /v2/report/win_loss': () => [200, { ok: true, kind: 'win_loss', supports: { cohort: true } }] };
  const old = await callTool('reports', { kind: 'win_loss', months: 6 }, routes);
  const now = await callTool('metrics', { kind: 'win_loss', months: 6 }, routes);
  assert.equal(old.text, now.text);
  assert.deepEqual(old.calls, now.calls);
  assert.equal(old.isError, false);
});

test('reports reads /v2/report/<kind> with only the params given', async () => {
  const { text, calls, isError } = await callTool('reports', { kind: 'revenue', months: 3 }, {
    'GET /v2/report/revenue': () => [200, { kind: 'revenue', as_of: '2026-12-01T00:00:00.000Z', params: { months: 3 }, supports: { headline: true } }],
  });
  assert.equal(isError, false);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].query, { months: '3' });
  assert.match(text, /"supports":\{"headline":true\}/);
});

test('an empty workspace is an answer, not a tool error', async () => {
  const { isError, text } = await callTool('reports', { kind: 'revenue' }, {
    'GET /v2/report/revenue': () => [200, { kind: 'revenue', ok: false, error: 'no_pipeline_history', detail: 'Connect a CRM' }],
  });
  assert.equal(isError, false);
  assert.match(text, /no_pipeline_history/);
});

test('metric passes measure and grouping through', async () => {
  const { calls } = await callTool('reports', { kind: 'metric', measure: 'stage_moves', since_days: 14, group_by: 'week' }, {
    'GET /v2/report/metric': () => [200, { kind: 'metric', rows: [] }],
  });
  assert.deepEqual(calls[0].query, { measure: 'stage_moves', since_days: '14', group_by: 'week' });
});

test('an unknown kind never reaches the API', async () => {
  const out = await client.callTool({ name: 'reports', arguments: { kind: 'forecastz' } });
  assert.equal(out.isError, true);
});

test('forecast passes the period through (GET-1664)', async () => {
  const { calls, isError } = await callTool('reports', { kind: 'forecast', period: 'quarter' }, {
    'GET /v2/report/forecast': () => [200, { kind: 'forecast', expected: 1000, band: { p10: 500, p50: 900, p90: 1500 } }],
  });
  assert.equal(isError, false);
  assert.deepEqual(calls[0].query, { period: 'quarter' });
});

test('forecast passes since and the commit ids through, the ids as one comma list (GET-1750)', async () => {
  const { calls, isError } = await callTool('reports', { kind: 'forecast', since: '2026-11-20', commit_evidenced: ['d1', 'd2'], commit_questioned: ['d3'] }, {
    'GET /v2/report/forecast': () => [200, { kind: 'forecast', expected: 1000 }],
  });
  assert.equal(isError, false);
  assert.deepEqual(calls[0].query, { since: '2026-11-20', commit_evidenced: 'd1,d2', commit_questioned: 'd3' });
});

test('a client on the old schema may send the commit ids as one comma string (GET-1782)', async () => {
  const { calls, isError } = await callTool('reports', { kind: 'forecast', commit_evidenced: 'd1, d2', commit_questioned: 'd3' }, {
    'GET /v2/report/forecast': () => [200, { kind: 'forecast', expected: 1000 }],
  });
  assert.equal(isError, false);
  assert.deepEqual(calls[0].query, { commit_evidenced: 'd1,d2', commit_questioned: 'd3' });
});

test('audit passes the area through (GET-1670)', async () => {
  const { calls, isError } = await callTool('reports', { kind: 'audit', area: 'pipeline' }, {
    'GET /v2/report/audit': () => [200, { kind: 'audit', rubric_version: '2026.12.1', scorecard: [], results: [] }],
  });
  assert.equal(isError, false);
  assert.deepEqual(calls[0].query, { area: 'pipeline' });
});

// GET-1660: the semantic layer. `definitions` reads what every number means, not a report.
test('reports { kind: definitions } reads /v2/metrics/definitions', async () => {
  const { text, calls, isError } = await callTool('reports', { kind: 'definitions' }, {
    'GET /v2/metrics/definitions': () => [200, { settings: { no_decision_counts_as_loss: true }, metrics: [{ key: 'win_rate', definition: 'Deals won as a share' }] }],
  });
  assert.equal(isError, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].path, '/v2/metrics/definitions');
  assert.match(text, /win_rate/);
});

test('audit with a snapshot POSTs the records the agent read to /v2/report/audit (GET-1677)', async () => {
  const snapshot = { deals: [{ id: '1', name: 'Harborline pilot', stage: 'appointmentscheduled' }], accounts: [{ id: 'c1', name: 'Harborline', domain: 'harborline.example' }] };
  const { calls, isError, text } = await callTool('reports', { kind: 'audit', snapshot }, {
    'POST /v2/report/audit': () => [200, { kind: 'audit', kept_snapshot: { kept: true }, results: [] }],
  });
  assert.equal(isError, false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, 'POST');
  assert.match(text, /"kept_snapshot"/);
});

test('a snapshot on any other kind is refused without a call', async () => {
  const { calls, isError } = await callTool('reports', { kind: 'revenue', snapshot: { deals: [{ id: '1' }] } }, {});
  assert.equal(isError, true);
  assert.equal(calls.length, 0);
});

test('the gtm-audit skill tells the agent which HubSpot fields to read, and never content; metrics points to it', async () => {
  // The field list left the metrics description for the skill (GET-1791): every session paid for it.
  const t = (await client.listTools()).tools.find((x) => x.name === 'metrics');
  assert.match(t.description, /gtm-audit skill/);
  const skill = await readFile(new URL('../../api/src/systemSkills/gtm-audit/SKILL.md', import.meta.url), 'utf8');
  for (const f of ['is_closed', 'closedate', 'hubspot_owner_id', 'closed_lost_reason', 'property history', 'never notes, emails']) assert.ok(skill.includes(f), f);
});

test('metrics takes the interview answers (GET-1791), the old audit_answers name lands there', async () => {
  const answers = [{ question_id: 'q1', choice: 'unknown', by: 'Odile, head of sales' }];
  const route = { 'POST /v2/report/audit/answers': () => [200, { kind: 'audit', interview: { questions: [] } }] };
  for (const [name, args] of [['audit_answers', { answers }], ['metrics', { kind: 'audit', answers }]]) {
    const r = await callTool(name, args, route);
    assert.equal(r.isError, false, r.text);
    assert.deepEqual(r.calls.map((c) => `${c.method} ${c.path}`), ['POST /v2/report/audit/answers'], name);
  }
  const wrong = await callTool('metrics', { kind: 'revenue', answers }, route);
  assert.equal(wrong.isError, true);
  assert.equal(wrong.calls.length, 0);
});

// GET-1837: the agent finds why we lose, who we lose to, and the top complaints.
test('metrics says where "why did we lose", "who do we lose to" and "top complaints" are answered', async () => {
  const d = (await client.listTools()).tools.find((t) => t.name === 'metrics').description;
  assert.match(d, /why did we lose/i);
  assert.match(d, /who do we lose to/i);
  assert.match(d, /complaints/);
  const { calls, isError } = await callTool('metrics', { kind: 'complaints', since: 'month' }, {
    'GET /v2/report/complaints': () => [200, { kind: 'complaints', complaints: [] }],
  });
  assert.equal(isError, false);
  assert.deepEqual(calls[0].query, { since: 'month' });
});
