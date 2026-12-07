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
  // The tools off the default list since GET-1712, served with toolset=all.
  const [c, d] = InMemoryTransport.createLinkedPair();
  await createServer({ toolset: 'all' }).connect(c);
  allClient = new Client({ name: 'test-all', version: '0.0.0' });
  await allClient.connect(d);
});
after(async () => { await client?.close(); await allClient?.close(); server.close(); });

let allClient;
const { UNLISTED_TOOLS } = await import('../src/upgradePath.js');
const { OLD_TOOL_NAMES } = await import('../src/toolHints.js');
const offList = (name) => UNLISTED_TOOLS.has(OLD_TOOL_NAMES[name] ?? name);

async function callTool(name, args, r) {
  routes = r; calls.length = 0;
  const out = await (offList(name) ? allClient : client).callTool({ name, arguments: args });
  return { text: out.content.map((c) => c.text).join('\n'), isError: !!out.isError, calls: [...calls] };
}

const UUID = '11111111-1111-4111-8111-111111111111';
const ACC = '22222222-2222-4222-8222-222222222222';

test('tools/list leads with the documented core, list_people is gone', async () => {
  const { tools } = await client.listTools();
  // metricsTools.js's tools (GET-1636) have their own tests; this one is about the rest of the surface.
  const cloud = (await import('../src/metricsTools.js')).toolNames;
  const names = tools.map((t) => t.name).filter((n) => !cloud.includes(n));
  // The everyday set (GET-1712), in order. Everything else is listed only with toolset=all.
  const core = ['whoami', 'brain', 'brief', 'search', 'find', 'conversations', 'score', 'record', 'sql', 'skills'];
  assert.deepEqual(names, core);
  assert.ok(!names.includes('list_people'));
  // `dashboards` left with Artifacts (GET-1489) and its tool was removed (GET-1765).
  assert.ok(!names.includes('dashboards'));
  assert.ok(!names.includes('read_brain') && !names.includes('write_brain'));
});

test('find deals: filters map to GET /v2/deals and rows render on one line', async () => {
  const { text, calls } = await callTool('find', { kind: 'deals', filters: { status: 'open', closing_within_days: 30 }, sort: 'close_date', limit: 10 }, {
    'GET /v2/deals': () => [200, { deals: [{
      id: UUID, name: 'Acme renewal', account: { entity_id: ACC, name: 'Acme', domain: 'acme.com' }, stage: 'Negotiation',
      canonical_stage: 'negotiation', status: 'open', amount: 48000, currency: 'USD', close_date: '2026-10-15',
      owner: { name: 'Odile', email: null }, pipeline: null, health: 62, win_probability: 0.42, close_within_30d: 0.18,
      last_activity_at: null, implied: false,
    }], limit: 10, offset: 0, has_more: true }],
  });
  assert.deepEqual(calls[0].query, { status: 'open', closing_within_days: '30', sort: 'close_date', limit: '10' });
  assert.match(text, /^1 deal · sorted by close_date · more available, page with offset 1/);
  assert.match(text, /• Acme renewal — Acme · Negotiation · open · \$48,000 · closes 2026-10-15 · win 42% \(18% in 30d\) · health 62 · owner Odile {2}\[1111/);
});

test('find deals: a deal with no currency reads as dollars, another currency keeps its code (GET-831)', async () => {
  const deal = (over) => ({ id: UUID, name: 'Acme pilot', account: { entity_id: ACC, name: 'Acme', domain: 'acme.com' }, stage: 'Demo',
    canonical_stage: 'demo', status: 'open', amount: 450, currency: null, close_date: null, owner: null, pipeline: null,
    health: null, win_probability: null, close_within_30d: null, last_activity_at: null, implied: false, ...over });
  const { text } = await callTool('find', { kind: 'deals' }, {
    'GET /v2/deals': () => [200, { deals: [deal({}), deal({ currency: 'EUR', amount: 1200 })], offset: 0, has_more: false }],
  });
  assert.match(text, /Acme · Demo · open · \$450 /);
  assert.match(text, /Acme · Demo · open · 1,200 EUR /);
  assert.doesNotMatch(text, /· 450 /);
});

test("find deals and context: the rep's forecast category and next step from the CRM (GET-1749)", async () => {
  const deal = { id: UUID, name: 'Harborline renewal', account: { entity_id: ACC, name: 'Harborline', domain: 'harborline.example' },
    stage: 'Contract Sent', canonical_stage: 'negotiation', status: 'open', amount: 9000, currency: 'USD', close_date: '2026-12-20',
    forecast_category: 'COMMIT', next_step: 'Security review', next_step_at: '2026-11-28T09:00:00Z',
    owner: null, pipeline: null, health: null, win_probability: null, close_within_30d: null, last_activity_at: null, implied: false };
  const { text } = await callTool('find', { kind: 'deals' }, { 'GET /v2/deals': () => [200, { deals: [deal], offset: 0, has_more: false }] });
  assert.match(text, /closes 2026-12-20 · rep forecast COMMIT · next step "Security review" \(set 2026-11-28\)/);
  const ctx = await callTool('context', { focus: UUID }, {
    'POST /v2/context': () => [200, { deal: { ...deal, stakeholders: [], claims: {} }, summary: 'Harborline summary', entity: { id: ACC } }],
  });
  assert.match(ctx.text, /rep forecast COMMIT · next step "Security review" \(set 2026-11-28\)/);
  const bare = await callTool('find', { kind: 'deals' }, { 'GET /v2/deals': () => [200, { deals: [{ ...deal, next_step: 'Call back', next_step_at: null, forecast_category: null }], offset: 0, has_more: false }] });
  assert.match(bare.text, /next step "Call back"(?! \(set)/);
  assert.doesNotMatch(bare.text, /rep forecast/);
});

test('find deals: new business or renewal, from the CRM deal type (GET-1829)', async () => {
  const deal = { id: UUID, name: 'Harborline 2027', account: { entity_id: ACC, name: 'Harborline', domain: 'harborline.example' },
    stage: 'Contract Sent', canonical_stage: 'negotiation', status: 'open', amount: 9000, currency: 'USD', close_date: '2026-12-20',
    deal_type: 'existingbusiness', owner: null, pipeline: null, health: null, win_probability: null, close_within_30d: null, last_activity_at: null, implied: false };
  const { text } = await callTool('find', { kind: 'deals' }, { 'GET /v2/deals': () => [200, { deals: [deal, { ...deal, deal_type: 'newbusiness' }, { ...deal, deal_type: 'Upsell' }], offset: 0, has_more: false }] });
  assert.match(text, /closes 2026-12-20 · renewal/);
  assert.match(text, /closes 2026-12-20 · new business/);
  assert.match(text, /closes 2026-12-20 · Upsell/, "a portal's own value is shown as is");
});

test('deals: on default weights the odds are a rank with what helps and hurts, never a percentage (GET-832)', async () => {
  const one = await callTool('deals', { account: 'acme.com' }, {
    'GET /v2/accounts/acme.com/outlook': () => [200, {
      entity_id: ACC, name: 'Acme', status: 'open', stage: 'demo', days_in_stage: 41, typical_days_in_stage: 21,
      odds: 'rank', rank: 3, of: 12, helping: ['engagement rising'], hurting: ['41d in demo (typical 21d)'],
      health: { score: 79, band: 'Healthy', signals: [], engagement: {} },
      model: { notes: ['Odds are a rank among the open deals, not a percentage: there are not enough won and lost deals yet.'] },
    }],
  });
  assert.match(one.text, /ODDS TO CLOSE: 3rd most likely of 12 open deals/);
  assert.match(one.text, /HELPING: engagement rising/);
  assert.match(one.text, /HURTING: 41d in demo \(typical 21d\)/);
  assert.doesNotMatch(one.text, /%|unknown|^CLOSE:/m);

  const list = await callTool('deals', {}, {
    'GET /v2/accounts/outlook': () => [200, {
      within_days: 30, odds: 'rank', ranked_by: 'how likely each is to close, compared with the other open deals', open_deals: 12, timing_known: 0,
      deals: [{ entity_id: ACC, name: 'Acme', stage: 'demo', days_in_stage: 41, odds: 'rank', rank: 1, of: 12,
        helping: ['ICP fit 88'], hurting: [], health: { score: 79, band: 'Healthy', watch: [] } }],
      model: { notes: [] },
    }],
  });
  assert.match(list.text, /1\. Acme \[2222[^\]]*\] — demo, 41d · health 79 Healthy/);
  assert.match(list.text, /helping: ICP fit 88/);
  assert.doesNotMatch(list.text, /%|unknown within/);
});

test('find: rows on a rank basis say the rank, not a percentage (GET-832)', async () => {
  const deals = await callTool('find', { kind: 'deals' }, {
    'GET /v2/deals': () => [200, { deals: [{ id: UUID, name: 'Acme pilot', account: { entity_id: ACC, name: 'Acme', domain: 'acme.com' },
      stage: 'Demo', canonical_stage: 'demo', status: 'open', amount: 450, currency: null, close_date: null, owner: null, pipeline: null,
      health: 79, win_probability: 0.08, close_within_30d: null, win_rank: 3, win_rank_of: 12, odds_basis: 'rank',
      last_activity_at: null, implied: false }], offset: 0, has_more: false }],
  });
  assert.match(deals.text, /· odds 3rd of 12 open · health 79/);
  assert.doesNotMatch(deals.text, /win 8%/);
  const accounts = await callTool('find', { kind: 'accounts', sort: 'win_chance' }, {
    'GET /v2/accounts': () => [200, { accounts: [{ entity_id: ACC, name: 'Acme', domain: 'acme.com', open_deals: 1,
      win_probability: 0.08, close_within_30d: null, win_rank: 1, win_rank_of: 12, odds_basis: 'rank' }], offset: 0, has_more: false }],
  });
  assert.match(accounts.text, /· odds 1st of 12 open/);
  assert.doesNotMatch(accounts.text, /win 8%/);
});

test('find people: stage → pipeline_stage, include_all → include=all', async () => {
  const { text, calls } = await callTool('find', { kind: 'people', filters: { account: 'acme.com', stage: 'demo', include_all: true } }, {
    'GET /v2/people': () => [200, { people: [{ id: UUID, name: 'Sarah Lee', job_title: 'VP Sales', company: 'Acme', email: 'sarah@acme.com', pipeline_stage: 'demo', icp_score: 81, icp_fit: true }], offset: 0, has_more: false }],
  });
  assert.deepEqual(calls[0].query, { account: 'acme.com', pipeline_stage: 'demo', include: 'all' });
  assert.match(text, /• Sarah Lee — VP Sales at Acme · sarah@acme\.com · demo · ICP 81 fit/);
});

test('find accounts with win_chance caps limit at 50 and shows odds', async () => {
  const { text, calls } = await callTool('find', { kind: 'accounts', filters: { icp_fit: true }, sort: 'win_chance', limit: 500 }, {
    'GET /v2/accounts': () => [200, { accounts: [{ entity_id: ACC, name: 'Acme', domain: 'acme.com', icp_score: 80, icp_tier: 'tier_1', open_deals: 1, pipeline_value: 48000, win_probability: 0.5, close_within_30d: null }], offset: 0, has_more: false }],
  });
  assert.equal(calls[0].query.limit, '50');
  assert.equal(calls[0].query.icp_fit, 'true');
  assert.match(text, /Acme — acme\.com · ICP 80 tier 1 · 1 open deal · \$48,000 pipeline · win 50%/);
});

test('find refuses a filter the kind does not support, without calling the API', async () => {
  const r1 = await callTool('find', { kind: 'deals', filters: { icp_fit: true } }, {});
  assert.equal(r1.calls.length, 0);
  assert.ok(r1.isError);
  assert.match(r1.text, /icp_fit is not a filter on deals\. Supported: account, pipeline/);
  assert.match(r1.text, /find accounts first/);
  const r2 = await callTool('find', { kind: 'deals', search: 'acme' }, {});
  assert.match(r2.text, /deals cannot be searched by text/);
  const r3 = await callTool('find', { kind: 'people', filters: { include_all: true, source: 'hubspot' } }, {});
  assert.match(r3.text, /source is not a filter on people with include_all/);
  const r4 = await callTool('find', { kind: 'accounts', sort: 'close_date' }, {});
  assert.match(r4.text, /sort 'close_date' is not available for accounts/);
  const r5 = await callTool('find', { kind: 'deals', filters: { status: 'active' } }, {});
  assert.match(r5.text, /open, won, lost/);
});

test('get_context with a deal id leads with the deal block', async () => {
  const { text, calls } = await callTool('context', { focus: `implied:${ACC}` }, {
    'POST /v2/context': () => [200, {
      deal: { id: `implied:${ACC}`, name: 'Acme deal', implied: true, account: { entity_id: ACC, name: 'Acme', domain: 'acme.com' },
        stage: 'Demo', canonical_stage: 'demo', status: 'open', amount: null, health: 55, days_in_stage: 12,
        stakeholders: [{ entity_id: UUID, name: 'Sarah Lee', title: 'VP Sales', role: 'economic_buyer' }],
        claims: { objections: [{ content: 'too pricey', label: 'Price' }], competitors: [], budget: [], timeline: [] } },
      summary: 'Acme summary', entity: { id: ACC },
    }],
  });
  assert.equal(calls[0].body.focus, `implied:${ACC}`);
  assert.match(text, /^DEAL: Acme deal {2}\[implied:2222.*\(implied: the account has no CRM deal\)/);
  assert.match(text, /stage Demo, 12d in stage · open · health 55/);
  assert.match(text, /Sarah Lee — VP Sales \(economic buyer\)/);
  assert.match(text, /\[objections\] Price: too pricey/);
  assert.ok(text.indexOf('DEAL:') < text.indexOf('ACCOUNT CONTEXT:'));
  assert.match(text, /entity_id: 2222.* · deal_id: implied:2222/);
});

test('get_context without a deal is unchanged', async () => {
  const { text } = await callTool('context', { focus: 'sarah@acme.com' }, {
    'POST /v2/context': () => [200, { summary: 'Sarah summary', entity: { id: UUID } }],
  });
  assert.match(text, /^Sarah summary/);
  assert.ok(!text.includes('DEAL:'));
  assert.ok(!text.includes('INTELLIGENCE'), 'no Intelligence, no section');
});

test('get_context prints the Intelligence as its own section, after the account facts (GET-1042)', async () => {
  const { text } = await callTool('context', { focus: 'sarah@acme.com', intent: 'draft_email' }, {
    'POST /v2/context': () => [200, {
      summary: 'Sarah summary', entity: { id: UUID },
      current_position: [{ category: 'budget', content: 'Budget is 12k', date: null, freshness: 'fresh' }],
      claims: [{ property: 'job_title', value: 'VP Sales', confidence: 0.9, freshness: 'fresh' }],
      intelligence: {
        text: '## Intelligence\n\n_What this workspace has learned, for this account._\n\n### Objection playbook — Migration\n\nLead with the migration plan. [objections:b1]',
        used: [{ key: 'objections', section: 'migration', blocks: ['b1'] }],
      },
    }],
  });
  assert.match(text, /INTELLIGENCE \(what this workspace has learned/);
  assert.match(text, /### Objection playbook — Migration\n\nLead with the migration plan\. \[objections:b1\]/);
  assert.ok(!text.includes('## Intelligence\n'), 'the section header replaces the markdown heading');
  assert.ok(text.indexOf('CURRENT POSITION') < text.indexOf('INTELLIGENCE'));
  assert.ok(text.indexOf('INTELLIGENCE') < text.indexOf('ATTRIBUTES'));
});

test('whoami shows what is set up inside the app, and an older API just omits it', async () => {
  const setup = { onboarded: true, accounts: 3, has_icp: false, integrations: ['fireflies', 'gmail_oauth'], email_connected: true, notetaker_connected: true, crm_connected: false,
    sync: { state: 'done', counts: { accounts: 4, people: 9, conversations: 24 } }, foundations: { done: [], missing: ['icp'] }, webhooks: 1, rev_plays: { used: 2, limit: 5 }, members: 3,
    plan: { name: 'Self-serve', trial_ends_at: '2026-11-15T00:00:00Z', credits_left: 400 } };
  const r = await callTool('whoami', {}, { 'GET /v2/workspace/whoami': () => [200, { workspace: { name: 'Acme Co' }, you: { name: 'Theo', scope: 'admin', roles: [] }, setup, usage: null }] });
  assert.match(r.text, /Connected: fireflies, gmail_oauth \(email yes, notetaker yes, CRM no\)/);
  assert.match(r.text, /Sync: done \(4 accounts, 9 people, 24 conversations\)/);
  assert.match(r.text, /Foundations missing: icp\. Webhooks: 1\. Workflows: 2 of 5\. Members: 3\./);
  assert.match(r.text, /trial ends/);
});

test('whoami renders both meters; null fields read as unlimited, a paused meter says what waits', async () => {
  const base = { workspace: { name: 'Acme Co' }, you: { name: 'Theo', scope: 'admin', roles: ['founder'] }, setup: { onboarded: true, accounts: 3, has_icp: true } };
  const a = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, { ...base, usage: { plan: 'level_2', usage_left_usd: 12.5, usage_paused: false, credits_left: 450, credits_paused: false, period_end: '2026-10-15T00:00:00Z' } }],
  });
  assert.match(a.text, /Usage: plan level_2 · usage \$12\.50 left · data credits 450 left · period ends 2026-10-15\./);
  const p = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, { ...base, usage: { plan: 'level_1', usage_left_usd: 0, usage_paused: true, credits_left: null, credits_paused: false } }],
  });
  assert.match(p.text, /usage \$0\.00 left \(PAUSED: reading and Play runs wait until usage is added\) · data credits unlimited/);
  const b = await callTool('whoami', {}, { 'GET /v2/workspace/whoami': () => [200, { ...base, usage: null }] });
  assert.match(b.text, /Usage: unavailable right now/);
});

test('set_icp writes the Brain\'s ICP file (GET-1791)', async () => {
  const { calls } = await callTool('set_icp', { body_md: '# ICP' }, {
    'PUT /v2/gtm-brain/file': () => [200, { file: { path: 'brain/icp/core.md', title: 'Ideal customer profile' } }],
  });
  assert.equal(calls[0].method, 'PUT');
  assert.equal(calls[0].path, '/v2/gtm-brain/file');
  assert.equal(calls[0].body.path, 'brain/icp/core.md');
  assert.equal(calls[0].body.text, '# ICP');
});

// GET-830: the task list is readable AND closable. Before, an agent told "that's done" had no
// move but to write a note while the task stayed open in every worklist.
test('tasks list: GET /v2/action-items with defaults, every row carries its task id', async () => {
  const TASK = `${ACC}:action_item.meeting_m1_0`;
  const { text, calls } = await callTool('tasks', { focus: 'dana@harborline.example' }, {
    'GET /v2/action-items': () => [200, { items: [{
      id: 'action_item.meeting_m1_0', task_id: TASK, entity_id: ACC, title: 'Send the Lumen pricing sheet',
      owner_kind: 'user', owner_name: 'Odile', status: 'open', due_at: '2026-10-14', source_type: 'meeting',
      recorded_at: '2026-10-09T10:00:00Z', account: 'Dana Wu', company: 'Harborline',
    }], count: 1, truncated: true }],
  });
  assert.equal(calls[0].method, 'GET');
  assert.deepEqual(calls[0].query, { owner: 'me', status: 'open', due: 'all', limit: '50', focus: 'dana@harborline.example' });
  assert.match(text, /1 open task on our side/);
  assert.match(text, /Send the Lumen pricing sheet · due 2026-10-14/);
  assert.match(text, /Harborline · Dana Wu · owner Odile · from meeting 2026-10-09/);
  assert.match(text, /more exist: raise limit/);
  assert.ok(text.includes(`task: ${TASK}`));
});

test('tasks done: POST /v2/action-items/status closes by id, with the reason, and reports misses', async () => {
  const TASK = `${ACC}:action_item.meeting_m1_0`;
  const { text, calls } = await callTool('tasks', { action: 'done', ids: [TASK, 'nope'], reason: 'sent on 10 Oct' }, {
    'POST /v2/action-items/status': () => [200, { status: 'done', results: [
      { id: TASK, ok: true, status: 'done', title: 'Send the Lumen pricing sheet' },
      { id: 'nope', ok: false, error: 'invalid_id' },
    ], counts: { ok: 1, failed: 1 } }],
  });
  assert.equal(calls[0].method, 'POST');
  assert.deepEqual(calls[0].body, { ids: [TASK, 'nope'], status: 'done', reason: 'sent on 10 Oct' });
  assert.match(text, /Closed 1 of 2 tasks/);
  assert.match(text, /✓ Send the Lumen pricing sheet/);
  assert.match(text, /✗ nope: not a task id/);
});

test('tasks reopen sends status open; done without ids asks for them and calls nothing', async () => {
  const TASK = `${ACC}:action_item.manual_x`;
  const re = await callTool('tasks', { action: 'reopen', ids: [TASK] }, {
    'POST /v2/action-items/status': () => [200, { status: 'open', results: [{ id: TASK, ok: true, status: 'open', title: 'Call back' }] }],
  });
  assert.deepEqual(re.calls[0].body, { ids: [TASK], status: 'open' });
  assert.match(re.text, /Reopened 1 of 1 task\./);
  const none = await callTool('tasks', { action: 'done' }, {});
  assert.equal(none.isError, true);
  assert.equal(none.calls.length, 0);
});

test('attention shows the task id on an open commitment', async () => {
  const TASK = `${ACC}:action_item.meeting_m1_0`;
  const { text } = await callTool('inbox', { action: 'attention' }, {
    'GET /v2/attention': () => [200, { items: [{ kind: 'open_commitment', entity_id: ACC, entity_name: 'Harborline',
      what: 'You owe: Send the Lumen pricing sheet', suggested_action: 'Follow up, or close it if it is already done',
      age_days: 2, task_id: TASK }], meta: { open_commitments: 1 } }],
  });
  assert.ok(text.includes(`task: ${TASK}`));
});

// GET-846: a rep's rules, said once. Checked rules are evaluated in the background; guidance only
// reaches the agent. The tool maps a stated rule onto a check or keeps it guidance.
const RULE = { id: 'r1', statement: 'Every meeting ends with a dated next step within 48 hours', kind: 'checked',
  check: { type: 'next_step_after_meeting', params: { hours: 48 }, label: 'Dated next step after every meeting', verifies: 'x' },
  weight: 'normal', status: 'active', created_at: '2026-10-12T10:00:00Z' };

test('rules add: POST /v2/rules with the mapped check; says whether it is checked', async () => {
  const { text, calls } = await callTool('rules', { action: 'add', statement: RULE.statement, check: 'next_step_after_meeting', hours: 48 }, {
    'POST /v2/rules': () => [201, { rule: RULE }],
  });
  assert.deepEqual(calls[0].body, { statement: RULE.statement, check: { type: 'next_step_after_meeting', params: { hours: 48 } } });
  assert.match(text, /Rule saved, checked in the background: Dated next step after every meeting \(48h\)/);
  const g = await callTool('rules', { action: 'add', statement: 'Lead with ROI for CFOs' }, {
    'POST /v2/rules': () => [201, { rule: { ...RULE, statement: 'Lead with ROI for CFOs', kind: 'guidance', check: null } }],
  });
  assert.deepEqual(g.calls[0].body, { statement: 'Lead with ROI for CFOs' });
  assert.match(g.text, /Rule saved as guidance/);
});

test('rules list, pause and remove; checks lists the catalogue', async () => {
  const list = await callTool('rules', {}, { 'GET /v2/rules': () => [200, { rules: [RULE], count: 1 }] });
  assert.match(list.text, /1 rule/);
  assert.match(list.text, /Every meeting ends with a dated next step within 48 hours/);
  assert.match(list.text, /id: r1/);
  const paused = await callTool('rules', { action: 'pause', id: 'r1' }, { 'PATCH /v2/rules/r1': () => [200, { rule: { ...RULE, status: 'paused' } }] });
  assert.deepEqual(paused.calls[0].body, { status: 'paused' });
  assert.match(paused.text, /Paused/);
  const removed = await callTool('rules', { action: 'remove', id: 'r1' }, { 'DELETE /v2/rules/r1': () => [200, { status: 'removed', id: 'r1' }] });
  assert.equal(removed.calls[0].method, 'DELETE');
  assert.match(removed.text, /Removed/);
  const checks = await callTool('rules', { action: 'checks' }, { 'GET /v2/rules/checks': () => [200, { checks: [{ type: 'reply_to_buyer_email', label: 'Reply to buyer emails', verifies: 'Every thread…', param: 'hours', default: 24 }] }] });
  assert.match(checks.text, /reply_to_buyer_email \(hours, default 24\)/);
  const bad = await callTool('rules', { action: 'pause' }, {});
  assert.match(bad.text, /Pass `id`/);
});

test('whoami counts accounts as companies and names an MCP tool next (GET-1011)', async () => {
  const { text, calls: sent } = await callTool('whoami', {}, {
    'GET /v2/workspace/whoami': () => [200, {
      workspace: { id: UUID, name: 'Acme' },
      you: { user_id: UUID, name: 'Dana Example', scope: 'admin', roles: ['founder'], capability: 'read_write' },
      setup: { onboarded: true, accounts: 12, people: 1340, has_icp: true },
      usage: null,
    }],
  });
  assert.equal(sent[0].path, '/v2/workspace/whoami');
  assert.match(text, /12 accounts · 1,340 people/);
  assert.match(text, /NEXT → ask what they want to work on; the RevOps skills/);
  assert.doesNotMatch(text, /`focus`/);
});

test('plays: templates, list, create, switches, test and approvals', async () => {
  const PLAY = { id: 'p1', name: 'Account handoff', enabled: true, trigger: { type: 'clock', frequency: 'weekly', at: '08:00' }, steps_count: 2, last_run_at: null };
  const t = await callTool('plays', { action: 'templates' }, { 'GET /v2/rev-plays/templates': () => [200, { templates: [
    { id: 'account_handoff', name: 'Account handoff', does: 'CS gets the summary.', trigger: 'deal_closed_won', needs: ['hubspot'], needs_to: true, available: true },
    { id: 'stale_deal', available: false, why_not: 'Nothing fires Stale deal detection as a workflow yet.' },
  ] }] });
  assert.match(t.text, /account_handoff: Account handoff\. CS gets the summary\. Trigger deal_closed_won\. Needs hubspot\. Needs `to`/);
  assert.match(t.text, /stale_deal: not available/);

  const list = await callTool('plays', {}, { 'GET /v2/rev-plays': () => [200, { rev_plays: [PLAY], plan: 'Self-serve', limit: 5, used: 1 }] });
  assert.match(list.text, /1 Play · Self-serve plan · yours 1 of 5, shared 0 of 5, on or off/);
  assert.match(list.text, /Account handoff \(on, shared\) · clock weekly 08:00 · 2 steps · last run never/);

  const made = await callTool('plays', { action: 'create', template: 'account_handoff', to: 'ida@harborline.example' }, {
    'POST /v2/rev-plays': () => [201, { rev_play: PLAY, warnings: ["HubSpot isn't connected, so the HubSpot step will stop the run."] }],
  });
  assert.deepEqual(made.calls[0].body, { template: 'account_handoff', to: 'ida@harborline.example' });
  assert.match(made.text, /Created Account handoff \(on\)/);
  assert.match(made.text, /Heads up: HubSpot/);

  const custom = await callTool('plays', { action: 'create', name: 'Mine', description: 'After every call, a summary to our stack.', trigger: { type: 'call_ended' }, steps: [{ type: 'agent', prompt: 'Sum it up' }, { type: 'webhook', url: 'https://a.example' }] }, {
    'POST /v2/rev-plays': () => [201, { rev_play: PLAY }],
  });
  assert.deepEqual(custom.calls[0].body.steps[1], { type: 'webhook', url: 'https://a.example' });

  const atLimit = await callTool('plays', { action: 'create', template: 'x' }, {
    'POST /v2/rev-plays': () => [402, { error: 'automation_limit_reached', message: 'This plan includes 5 workflows, on or off, and all are in use.' }],
  });
  assert.equal(atLimit.isError, true);
  assert.match(atLimit.text, /5 workflows/);

  const off = await callTool('plays', { action: 'disable', id: 'p1' }, { 'PATCH /v2/rev-plays/p1': () => [200, { rev_play: { ...PLAY, enabled: false } }] });
  assert.deepEqual(off.calls[0].body, { enabled: false });
  assert.match(off.text, /is off/);

  const shared = await callTool('plays', { action: 'share', id: 'p1' }, { 'PATCH /v2/rev-plays/p1': () => [200, { rev_play: { ...PLAY, visibility: 'shared' } }] });
  assert.deepEqual(shared.calls[0].body, { visibility: 'shared' });
  assert.match(shared.text, /only admins can change it/);

  const gone = await callTool('plays', { action: 'delete', id: 'p1' }, { 'DELETE /v2/rev-plays/p1': () => [200, { deleted: true, id: 'p1' }] });
  assert.match(gone.text, /slot is free/);
  assert.equal((await callTool('plays', { action: 'delete' }, {})).isError, true);

  // The team's CRM profile (GET-1381): read (now from HubSpot with refresh), then confirmed as is or edited.
  const prof = await callTool('plays', { action: 'crm_profile', refresh: true }, { 'GET /v2/rev-plays/crm-profile': () => [200, { text: 'Not confirmed yet. Pipelines: New business' }] });
  assert.equal(prof.calls[0].query.refresh, '1');
  assert.match(prof.text, /Not confirmed yet/);
  const conf = await callTool('plays', { action: 'crm_profile', profile: { pipelines: [{ id: '555', counts: false }] } }, { 'PUT /v2/rev-plays/crm-profile': () => [200, { text: 'Confirmed 2026-11-16.' }] });
  assert.deepEqual(conf.calls[0].body, { profile: { pipelines: [{ id: '555', counts: false }] } });
  assert.match(conf.text, /^Confirmed\./);

  const started = await callTool('plays', { action: 'test', id: 'p1' }, { 'POST /v2/rev-plays/p1/test': () => [202, { run_id: 'r1', trigger: { label: 'Run now' } }] });
  assert.match(started.text, /every send held/);
  assert.match(started.text, /run_id: r1/);

  const run = await callTool('plays', { action: 'run', id: 'p1', run_id: 'r1' }, { 'GET /v2/rev-plays/p1/runs/r1': () => [200, { run: { status: 'ok', automation: { name: 'Account handoff' }, steps: [{ step: 2, name: 'Email', status: 'held', detail: 'Would email ida@harborline.example' }] } }] });
  assert.match(run.text, /Account handoff: ok/);
  assert.match(run.text, /2\. Email: held · Would email/);

  const waiting = await callTool('plays', { action: 'approvals' }, { 'GET /v2/approvals': () => [200, { approvals: [{ run_id: 'r2', automation: { name: 'CRM sync back' }, rows: [['Field', 'Next step']] }] }] });
  assert.match(waiting.text, /CRM sync back[\s\S]*run_id: r2[\s\S]*Field: Next step/);
  const yes = await callTool('plays', { action: 'approve', run_id: 'r2' }, { 'POST /v2/approvals/r2/approve': () => [200, { ok: true }] });
  assert.match(yes.text, /Approved/);

  assert.equal((await callTool('plays', { action: 'create' }, {})).isError, true);
  assert.equal((await callTool('plays', { action: 'enable' }, {})).isError, true);
});

test('my_desk: pins to follow, skills to open, new documents; assign says who got it (GET-1122)', async () => {
  const desk = { pins: [{ id: 'p', title: 'Next steps', body: 'End every call with a dated next step.', new: true }], skills: [{ id: 's1', title: 'Call prep', new: false }], new_documents: [{ id: 'd', title: 'Q1 push', folder: 'Initiatives' }] };
  const r = await callTool('my_desk', {}, { 'GET /v2/desk': () => [200, desk] });
  assert.match(r.text, /\[new\] Next steps: End every call/);
  assert.match(r.text, /Call prep  id s1/);
  const open = await callTool('my_desk', { skill: 's1' }, { 'GET /v2/desk/skills/s1': () => [200, { title: 'Call prep', body: 'Read the account first.' }] });
  assert.match(open.text, /Read the account first/);
  const empty = await callTool('my_desk', {}, { 'GET /v2/desk': () => [200, { pins: [], skills: [], new_documents: [] }] });
  assert.equal(empty.text, 'Nothing on your desk.');
  const a = await callTool('assign', { kind: 'pin', title: 'T', body: 'B', target_role: 'sdr' }, { 'POST /v2/assignments': () => [201, { kind: 'pin', title: 'T', audience: 'Role: sdr' }] });
  assert.match(a.text, /Assigned pin "T" to Role: sdr/);
  const back = await callTool('my_desk', { rollback: 'c1' }, { 'POST /v2/changes/c1/rollback': () => [200, { title: 'T' }] });
  assert.match(back.text, /Rolled back "T"/);
});

test('my_desk saves a skill of their own', async () => {
  const r = await callTool('my_desk', { save_title: 'My prep', save_body: 'Do this.' }, { 'POST /v2/desk/skills': () => [201, { title: 'My prep' }] });
  assert.match(r.text, /Saved your skill "My prep"/);
});

test('records (the schema half): reads the schema, and scaffolds a whole model in one call', async () => {
  const model = await callTool('records', {}, { 'GET /v2/fields': () => [200, {
    object_list: [
      { key: 'company', plural: 'Companies', standard: true, fields: [{ key: 'name', label: 'Name', type: 'text', standard: true }] },
      { key: 'rocket', plural: 'Rockets', standard: false, fields: [{ key: 'name', label: 'Name', type: 'text', standard: true }, { key: 'status', label: 'Status', type: 'select', options: ['Active', 'Retired'], filled_by: 'ai' }] },
    ],
    links: [{ key: 'rocket_manufacturer', from_object: 'rocket', to_object: 'company', label: 'Manufacturer', inverse_label: 'Rockets', cardinality: 'one', standard: false }],
    is_admin: true,
  }] });
  assert.match(model.text, /Rockets \(rocket\)/);
  assert.match(model.text, /status \(Status, select: Active \| Retired, AI fills it\)/);
  assert.match(model.text, /rocket → company: "Manufacturer" \/ "Rockets", one  key rocket_manufacturer/);

  const built = await callTool('records', {
    objects: [{ label: 'Rocket', fields: [{ label: 'Status', type: 'select', options: ['Active', 'Retired'] }] }],
    links: [{ from: 'Rocket', to: 'company', label: 'Manufacturer' }],
  }, { 'POST /v2/fields/scaffold': () => [201, {
    made: { objects: [{ key: 'rocket', plural: 'Rockets' }], fields: [{ object: 'rocket', key: 'status' }], links: [{ key: 'rocket_manufacturer', from_object: 'rocket', to_object: 'company', label: 'Manufacturer' }] },
    skipped: [], errors: [],
  }] });
  assert.equal(built.calls[0].method, 'POST');
  assert.equal(built.calls[0].body.objects[0].label, 'Rocket');
  assert.match(built.text, /Objects added: Rockets \(rocket\)/);
  assert.match(built.text, /Relationships added: rocket → company "Manufacturer"/);
});

test('records (the schema half): a scaffold keeps the request on its version; history lists versions; undo, and a refused undo (GET-1173)', async () => {
  const V = '22222222-2222-4222-8222-222222222222';
  const built = await callTool('records', { note: 'set up rockets', objects: [{ label: 'Rocket' }] }, { 'POST /v2/fields/scaffold': () => [201, {
    made: { objects: [{ key: 'rocket', plural: 'Rockets' }], fields: [], links: [] }, skipped: [], errors: [], version_id: V,
  }] });
  assert.equal(built.calls[0].body.note, 'set up rockets');
  assert.match(built.text, new RegExp(`Saved as version ${V}`));

  const history = await callTool('records', { history: true }, { 'GET /v2/fields/versions': () => [200, { set_up: true, versions: [
    { id: V, created_at: '2026-11-06T10:00:00Z', summary: 'Added Rockets', via: 'agent', note: 'set up rockets', undone_by: null },
  ] }] });
  assert.equal(history.calls[0].query.limit, '30');
  assert.match(history.text, /2026-11-06 10:00 Added Rockets \(by an agent, asked: "set up rockets"\)  id 2222/);

  const undone = await callTool('records', { undo: V }, { [`POST /v2/fields/versions/${V}/undo`]: () => [200, { ok: true, version_id: UUID }] });
  assert.match(undone.text, /^Undone\./);

  const refused = await callTool('records', { undo: V }, { [`POST /v2/fields/versions/${V}/undo`]: () => [409, {
    error: 'changed_since', conflicts: [{ kind: 'field', object: 'rocket', key: 'status', label: 'Stage', reason: 'changed_since' }],
  }] });
  assert.equal(refused.isError, false);
  assert.match(refused.text, /Not undone: .*field rocket\.status \("Stage"\)/);
});

test('records (the schema half): option colours and a currency, on a new field and on one that exists (GET-1236)', async () => {
  const model = await callTool('records', {}, { 'GET /v2/fields': () => [200, {
    object_list: [{ key: 'lead', plural: 'Leads', standard: false, fields: [
      { key: 'source', label: 'Source', type: 'select', options: ['Harborline', 'Web'], config: { option_colors: { Harborline: 'red' } } },
      { key: 'fee', label: 'Fee', type: 'currency', config: { currency: 'EUR' } },
      { key: 'total', label: 'Total', type: 'rollup', config: { fn: 'sum', field: 'fee', link: 'l', result_type: 'currency', currency: 'EUR' } },
    ] }],
    links: [], is_admin: true,
  }] });
  assert.match(model.text, /source \(Source, select: Harborline \[red\] \| Web\)/);
  assert.match(model.text, /fee \(Fee, currency in EUR\)/);
  assert.match(model.text, /total \(Total, rollup sum of fee via l in EUR\)/);

  const built = await callTool('records', {
    fields: [{ object: 'lead', label: 'Stage', type: 'select', options: ['New', { label: 'Won', color: 'green' }], option_colors: { New: 'gray' } },
      { object: 'lead', label: 'Budget', type: 'currency', currency: 'CHF' }],
  }, { 'POST /v2/fields/scaffold': () => [201, { made: { objects: [], fields: [{ object: 'lead', key: 'stage' }, { object: 'lead', key: 'budget' }], links: [] }, skipped: [], errors: [] }] });
  assert.deepEqual(built.calls[0].body.fields[0].options, ['New', { label: 'Won', color: 'green' }]);
  assert.deepEqual(built.calls[0].body.fields[0].option_colors, { New: 'gray' });
  assert.equal(built.calls[0].body.fields[1].currency, 'CHF');

  const updated = await callTool('records', { update: [
    { object: 'lead', key: 'source', option_colors: { Web: 'blue', Harborline: null } },
    { object: 'lead', key: 'fee', currency: 'GBP' },
    { object: 'lead', key: 'bad', currency: 'POUNDS' },
  ] }, {
    'PATCH /v2/fields/lead/source': () => [200, { field: {} }],
    'PATCH /v2/fields/lead/fee': () => [200, { field: {} }],
    'PATCH /v2/fields/lead/bad': () => [400, { error: 'bad_currency' }],
  });
  assert.deepEqual(updated.calls.map(c => `${c.method} ${c.path}`), ['PATCH /v2/fields/lead/source', 'PATCH /v2/fields/lead/fee', 'PATCH /v2/fields/lead/bad']);
  assert.deepEqual(updated.calls[0].body, { option_colors: { Web: 'blue', Harborline: null } });
  assert.deepEqual(updated.calls[1].body, { currency: 'GBP' });
  assert.match(updated.text, /Updated: lead\.source, lead\.fee\./);
  assert.match(updated.text, /Not updated: lead\.bad \(bad_currency\)/);
});

test('records: list, create with values, link', async () => {
  const list = await callTool('records', { object: 'rocket' }, { 'GET /v2/fields/records/rocket': () => [200, { total: 1, records: [
    { id: UUID, name: 'Falcon', values: { status: 'Active' }, links: { 'out:rocket_manufacturer': [{ id: ACC, name: 'Northwind', object: 'company' }] } },
  ] }] });
  assert.match(list.text, /Falcon  id 1111/);
  assert.match(list.text, /status: Active/);
  assert.match(list.text, /rocket_manufacturer → Northwind/);
  // Paged on the server (GET-1247): the first 100.
  assert.deepEqual(list.calls[0].query, { limit: '100' });

  // The values go in the create call itself (GET-1234), so "record created" sees them.
  const made = await callTool('records', { object: 'rocket', create: true, name: 'Starling', values: { status: 'Active' } }, {
    'POST /v2/fields/records/rocket': () => [201, { record: { id: UUID, name: 'Starling', values: { status: 'Active' } } }],
  });
  assert.deepEqual(made.calls.map(c => `${c.method} ${c.path}`), ['POST /v2/fields/records/rocket']);
  assert.deepEqual(made.calls[0].body, { name: 'Starling', values: { status: 'Active' } });
  assert.match(made.text, /with status/);

  const linked = await callTool('records', { link: 'rocket_manufacturer', from: UUID, to: ACC }, { 'POST /v2/fields/record-links': () => [201, { ok: true }] });
  assert.equal(linked.text, 'Linked.');
});

test('records (the schema half): email and phone fields are scaffolded and read back by type (GET-1217)', async () => {
  const built = await callTool('records', {
    objects: [{ label: 'Vendor', fields: [{ label: 'Billing email', type: 'email' }, { label: 'Support line', type: 'phone' }] }],
  }, { 'POST /v2/fields/scaffold': () => [201, {
    made: { objects: [{ key: 'vendor', plural: 'Vendors' }], fields: [{ object: 'vendor', key: 'billing_email' }, { object: 'vendor', key: 'support_line' }], links: [] },
    skipped: [], errors: [],
  }] });
  assert.deepEqual(built.calls[0].body.objects[0].fields.map(f => f.type), ['email', 'phone']);
  assert.match(built.text, /Fields added: vendor\.billing_email, vendor\.support_line/);

  const model = await callTool('records', {}, { 'GET /v2/fields': () => [200, {
    object_list: [{ key: 'vendor', plural: 'Vendors', standard: false, fields: [
      { key: 'name', label: 'Name', type: 'text', standard: true },
      { key: 'billing_email', label: 'Billing email', type: 'email' },
      { key: 'support_line', label: 'Support line', type: 'phone' },
    ] }],
    links: [], is_admin: true,
  }] });
  assert.match(model.text, /billing_email \(Billing email, email\)/);
  assert.match(model.text, /support_line \(Support line, phone\)/);
});

test('records (the schema half): a rollup can count only some linked records with where (GET-1234)', async () => {
  const built = await callTool('records', {
    fields: [{ object: 'company', label: 'Refunded', type: 'rollup', link: 'Refunds', fn: 'count', where: { field: 'Status', in: ['Refunded'] } }],
  }, { 'POST /v2/fields/scaffold': () => [201, { made: { objects: [], fields: [{ object: 'company', key: 'refunded' }], links: [] }, skipped: [], errors: [] }] });
  assert.deepEqual(built.calls[0].body.fields[0].where, { field: 'Status', in: ['Refunded'] });
});

// GET-1271: cards, then one source's words; a call you weren't on is locked, said plainly.
test('conversations: cards with our summary or a private note, then a ref read locked or in passages', async () => {
  const { text: list } = await callTool('conversations', { tags: ['pricing'] }, { 'GET /v2/conversations': () => [200, { conversations: [
    { ref: 'source://wispr/a', kind: 'call', title: 'Meeting: Rowan', occurred_at: '2026-11-10T10:00:00Z', participants: [{ name: 'Rowan', side: 'them' }],
      call_type: 'prospect_discovery', summary: 'Rowan walked through the close.', tags: ['pricing'], read_status: 'read' },
    { ref: 'source://wispr/b', kind: 'call', title: 'Meeting: Tamsin', occurred_at: '2026-11-09T10:00:00Z', participants: [], words_private: true, summary: null, tags: [], read_status: 'failed' },
  ], has_more: false }] });
  assert.match(list, /Rowan walked through the close\./);
  assert.match(list, /summary private/);
  assert.match(list, /FAILED/);
  assert.match(list, /ref source:\/\/wispr\/a/);
  const { text: locked } = await callTool('conversations', { ref: 'source://wispr/b' }, { 'GET /v2/conversations/source': () => [200, { ref: 'source://wispr/b', kind: 'call', locked: true }] });
  assert.match(locked, /LOCKED/);
  assert.doesNotMatch(locked, /Rowan/);
  const { text: found } = await callTool('conversations', { ref: 'source://wispr/a', find: 'budget' }, { 'GET /v2/conversations/source': () => [200, { ref: 'source://wispr/a', kind: 'call', find: 'budget', passages: ['Rowan: the budget is approved'] }] });
  assert.match(found, /PASSAGES matching "budget"/);
  assert.match(found, /budget is approved/);
});

// GET-1272: search inside calls returns passages with where to read on.
test('conversations search: passages with ref and offset, or a plain nothing', async () => {
  const { text } = await callTool('conversations', { search: 'budget approved' }, { 'GET /v2/conversations/search': () => [200, { semantic: true, passages: [
    { ref: 'source://wispr/a', title: 'Fernpoint intro', occurred_at: '2026-11-10T10:00:00Z', line_from: 12, line_to: 18, offset: 4200, passage: 'Rowan: the budget is approved' },
  ] }] });
  assert.match(text, /words and meaning/);
  assert.match(text, /newer calls first/);
  assert.match(text, /budget is approved/);
  assert.match(text, /ref source:\/\/wispr\/a  offset 4200/);
  const { text: none } = await callTool('conversations', { search: 'zebra' }, { 'GET /v2/conversations/search': () => [200, { passages: [] }] });
  assert.match(none, /Nothing you may read matches/);
});

// GET-1287: one search over facts, Pulse, and calls and emails; one part failing hides nothing else.
test('search asks facts, Pulse and calls at once and says what to open next', async () => {
  const { text, calls } = await callTool('search', { q: 'pricing' }, {
    'POST /v2/query': () => [200, { items: [{ entity_id: ACC, entity_name: 'Acme', content: 'Wants a custom plan', date: '2026-11-03' }] }],
    'GET /v2/pulse': () => [200, { topics: [{ name: 'Pricing', headline: 'Custom setup only' }], points: [{ topic: 'Pricing', text: 'No self-serve plan', last_said_at: '2026-11-03', from: [{ name: 'Rhea Sethi' }] }] }],
    'GET /v2/conversations/search': () => [500, { error: 'down' }],
  });
  assert.equal(calls.find((c) => c.path === '/v2/query').body.scope.facts, true);
  assert.match(text, /topic Pricing: Custom setup only/);
  assert.match(text, /Pricing: No self-serve plan \[2026-11-03\] \(from Rhea Sethi\)/);
  assert.match(text, new RegExp(`Acme \\[${ACC}\\]: Wants a custom plan`));
  assert.match(text, /Could not search calls just now/);
});

test('rev_plays: get, update and docs (GET-1370)', async () => {
  const PLAY = { id: 'p1', name: 'Monday targets', enabled: true, visibility: 'personal', version: 3,
    trigger: { type: 'clock', frequency: 'weekly', at: '07:30', timezone: 'Europe/Berlin', day_of_week: 1 },
    steps: [{ id: 'find', type: 'agent', prompt: 'List them' }, { id: 'save', type: 'save_rows', table: 'Target accounts', rows: '{{steps.find.output}}' }] };
  const got = await callTool('plays', { action: 'get', id: 'p1' }, { 'GET /v2/rev-plays/p1': () => [200, { rev_play: PLAY, recent_runs: [
    { id: 'r1', status: 'ok', started_at: new Date().toISOString(), output: { summary: '2. Save rows: Saved 4 rows to Target accounts', write_ups: ['d1'], pages: [], rows: [{ step: 2, table: 'target_account', table_label: 'Target accounts', count: 4, record_ids: [] }] } },
  ] }] });
  assert.match(got.text, /Monday targets \(on, yours\) · version 3/);
  assert.match(got.text, /"timezone":"Europe\/Berlin"/);
  assert.match(got.text, /2\. \{"id":"save","type":"save_rows"/);
  assert.match(got.text, /run r1 · ok · .* · page d1, saved 4 to Target accounts/);

  const upd = await callTool('plays', { action: 'update', id: 'p1', trigger: { type: 'clock', frequency: 'daily', at: '06:00' } }, {
    'PATCH /v2/rev-plays/p1': () => [200, { rev_play: { ...PLAY, version: 4, trigger: { type: 'clock', frequency: 'daily', at: '06:00' } } }],
  });
  assert.deepEqual(upd.calls[0].body, { trigger: { type: 'clock', frequency: 'daily', at: '06:00' } });
  assert.match(upd.text, /Updated Monday targets \(on\), clock daily 06:00, version 4/);
  assert.equal((await callTool('plays', { action: 'update', id: 'p1' }, {})).isError, true);
  assert.equal((await callTool('plays', { action: 'get' }, {})).isError, true);

  const refused = await callTool('plays', { action: 'update', id: 'p1', trigger: { type: 'deal_stalled' } }, {
    'PATCH /v2/rev-plays/p1': () => [409, { error: 'trigger_not_live', message: 'Nothing fires deal_stalled yet.' }],
  });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /Nothing fires deal_stalled/);

  const docs = await callTool('plays', { action: 'docs' }, { 'GET /v2/workflows/triggers': () => [200, {
    triggers: [{ key: 'clock', label: 'On a schedule', live: true, takes: 'frequency, at', example: { type: 'clock', at: '08:00' } }, { key: 'deal_stalled', label: 'When a deal stalls', live: false }],
    step_types: [{ type: 'save_rows', description: 'Save a list of rows into a workspace table' }],
  }] });
  assert.match(docs.text, /• clock: On a schedule\. Takes frequency, at\. e\.g\. \{"type":"clock","at":"08:00"\}/);
  assert.doesNotMatch(docs.text, /deal_stalled/);
  assert.match(docs.text, /• save_rows: Save a list of rows/);
});

test('plays: the description lets an agent build any Play without the app', async () => {
  const { tools } = await allClient.listTools();
  const d = tools.find(t => t.name === 'plays')?.description ?? '';
  for (const trig of ['clock', 'call_ended', 'deal_closed_won', 'deal_closed_lost', 'deal_stage_changed', 'icp_tier_changed', 'account_signal', 'hubspot_field_changed', 'posthog_event', 'webhook_in', 'record_created', 'record_field_changed', 'monitor']) assert.match(d, new RegExp(`\\b${trig}\\b`), trig);
  for (const step of ['agent', 'gmail', 'email', 'slack', 'webhook', 'hubspot', 'document', 'save_rows', 'update_record', 'create_record', 'pick_posts', 'only_if', 'wait', 'approval']) assert.match(d, new RegExp(`\\b${step}\\b`), step);
  assert.match(d, /propose first/i);
  assert.match(d, /timezone/);
});

// ── Playbooks (GET-1376): the agent reads the library before it sets anything up ──
test('plays playbooks lists the library, playbook reads one, create passes the playbook on', async () => {
  const list = await callTool('plays', { action: 'playbooks' }, {
    'GET /v2/rev-plays/playbooks': () => [200, { playbooks: [{ slug: 'win-loss', title: 'Win/loss', prompt: 'Build my win/loss analysis', outputs: ['table', 'page', 'dashboard'] }] }],
  });
  assert.match(list.text, /win-loss: Win\/loss\. "Build my win\/loss analysis" Output: table, page, dashboard\./);
  const one = await callTool('plays', { action: 'playbook', slug: 'win-loss' }, {
    'GET /v2/rev-plays/playbooks/win-loss': () => [200, { text: '# Playbook: Win/loss (win-loss)\nrequired steps: memory, agent:win_loss_reason' }],
  });
  assert.match(one.text, /required steps: memory, agent:win_loss_reason/);
  const made = await callTool('plays', { action: 'create', name: 'Win/loss', description: 'Why each deal was won or lost.', playbook: 'win-loss', trigger: { type: 'manual' }, steps: [{ type: 'memory' }] }, {
    'POST /v2/rev-plays': () => [422, { error: 'playbook_steps_missing', message: 'It is missing an agent step with action win_loss_reason.' }],
  });
  assert.equal(made.calls[0].body.playbook, 'win-loss');
  assert.equal(made.isError, true);
  assert.match(made.text, /missing an agent step with action win_loss_reason/);
});

// GET-1379: the agent passes the user's words so the playbook names ONE workflow, and the send steps the
// user asked for so they are not flagged. Playbook-shaped asks go to workflows, not save_page.
test('plays playbook passes the request on; create passes what the user asked for; texts route to plays', async () => {
  const one = await callTool('plays', { action: 'playbook', slug: 'win-loss', request: 'now create a workflow for me to do that kind of work' }, {
    'GET /v2/rev-plays/playbooks/win-loss': () => [200, { text: 'Set up ONE workflow\nFor this request, set up: Quarterly report.' }],
  });
  assert.equal(one.calls[0].query.request, 'now create a workflow for me to do that kind of work');
  assert.match(one.text, /For this request, set up: Quarterly report/);
  const made = await callTool('plays', { action: 'create', name: 'Quarterly win/loss', description: 'The quarter\'s win/loss, by email.', playbook: 'win-loss', asked: ['gmail'], trigger: { type: 'manual' }, steps: [{ type: 'memory' }] }, {
    'POST /v2/rev-plays': () => [201, { rev_play: { id: 'w1', name: 'Quarterly win/loss', enabled: true, trigger: { type: 'manual' } }, warnings: [] }],
  });
  assert.deepEqual(made.calls[0].body.asked, ['gmail']);
  const { tools } = await allClient.listTools();
  const wf = tools.find(t => t.name === 'plays').description;
  assert.match(wf, /set up ONE Play/);
  assert.match(wf, /Never list our setups/);
  assert.match(wf, /never write the result yourself/);
});

// ── GTM job skills (GET-1383): the agent opens the job's skill, then advises or builds one thing ──
test('the server instructions: open the GTM job skill first, two modes, our expertise as its own', async () => {
  const { SERVER_INSTRUCTIONS } = await import('../src/server.js');
  assert.equal(client.getInstructions(), SERVER_INSTRUCTIONS, 'sent to every host as the MCP instructions');
  assert.match(SERVER_INSTRUCTIONS, /open its skill: skills \{ topic: /);
  assert.match(SERVER_INSTRUCTIONS, /TWO MODES\. Exploring/);
  assert.match(SERVER_INSTRUCTIONS, /suggest two or three setups as your own advice, tied to what you found/);
  assert.match(SERVER_INSTRUCTIONS, /Asked for one specific thing: build exactly that, with no menu\./);
  assert.match(SERVER_INSTRUCTIONS, /never say \\"the skill says\\"|never say "the skill says"/);
  assert.ok(!/—/.test(SERVER_INSTRUCTIONS), 'no em dashes');
});

test('skills { topic } opens the GTM job skill that fits, and lists the jobs', async () => {
  const r = await callTool('skills', { topic: 'help me with objections' }, {
    'GET /v2/desk/find': () => [200, { topic: 'help me with objections', skills: [{ id: 'system:objections', title: 'Objections' }, { id: 'system:coach-reps-from-calls', title: 'Coach reps from their calls' }],
      best: { id: 'system:objections', title: 'Objections', body: 'How to use this: ...\n\n## How to think about it' } }],
  });
  assert.equal(r.calls[0].query.topic, 'help me with objections');
  assert.match(r.text, /^# Objections\n\nHow to use this/);
  assert.match(r.text, /Also close: Coach reps from their calls \(skills \{ skill: "system:coach-reps-from-calls" \}\)/);
  const none = await callTool('skills', { topic: 'make me a sandwich' }, { 'GET /v2/desk/find': () => [200, { skills: [], jobs: [{ id: 'system:objections', title: 'Objections', match: ['objection', 'pushback'] }] }] });
  assert.match(none.text, /No GTM job skill fits that\. The jobs:\n• Objections  id system:objections  \(objection, pushback\)/);
  const desk = await callTool('skills', {}, { 'GET /v2/desk': () => [200, { pins: [], skills: [], new_documents: [], jobs: [{ id: 'system:objections', title: 'Objections', match: ['objection', 'objections', 'pushback', 'push back', 'concern'] }] }] });
  assert.match(desk.text, /GTM JOBS \(open the one that fits before you advise or build/);
  assert.match(desk.text, /• Objections  id system:objections  \(objection, objections, pushback, push back\)/);
  const { tools } = await client.listTools();
  const d = tools.find(t => t.name === 'skills');
  assert.match(d.description, /pass `topic` with what the person asked/);
  assert.ok(d.inputSchema.properties.topic);
});

test('plays and save_page know pages kept current and the objections dashboard', async () => {
  const { tools } = await allClient.listTools();
  const wf = tools.find(t => t.name === 'plays').description;
  assert.match(wf, /objections, pre-meeting brief/);
  assert.match(wf, /keeps ONE page current, rewritten in place each run/);
  assert.match(wf, /save_dashboard \{template: win_loss\|pipeline\|objections\|table\}/);
  assert.match(wf, /\{objections:\{since:'quarter'\}\}/);
  const sp = tools.find(t => t.name === 'save_page');
  if (!sp) return;
  assert.ok(sp.inputSchema.properties.page_key);
  const r = await callTool('save_page', { kind: 'report', title: 'Objection playbook', markdown: '## Security\n\nAnswer.', page_key: 'objection-playbook' }, {
    'POST /v2/documents': (c) => [201, { document_id: 'd1', title: c.body.title, version: 2, url: 'https://app/x', sources: 0 }],
  });
  assert.equal(r.calls[0].body.page_key, 'objection-playbook');
  assert.match(r.text, /\(v2, the same page, kept current\)/);
});

// GET-1399, GET-1440: the Inbox, the same rows as the app's, closable from the agent.
test('inbox lists who to go back to, and done closes rows by id', async () => {
  const ROW = '33333333-3333-4333-8333-333333333333';
  const { text, calls } = await callTool('inbox', { kind: 'followup' }, {
    'GET /v2/inbox': () => [200, { items: [{ id: ROW, kind: 'followup', label: 'Follow-up due', signal: 'Said: send the pricing after the board meeting, 3 Nov call', icp: { score: 84, reason: 'Sales-led, 40 reps' },
      person: { id: UUID, name: 'Mira Holt', email: 'mira@harborline.example' }, account: { id: ACC, name: 'Harborline' }, deal: null }] }],
  });
  assert.ok(text.includes('[Follow-up due] Mira Holt at Harborline · Said: send the pricing after the board meeting, 3 Nov call · ICP 84'));
  assert.ok(text.includes('fit: Sales-led, 40 reps'));
  assert.ok(text.includes(`id: ${ROW}`));
  assert.equal(calls[0].query?.kind ?? new URL(calls[0].url ?? 'http://x/?kind=followup').searchParams.get('kind'), 'followup');
  const done = await callTool('inbox', { action: 'done', ids: [ROW] }, { [`POST /v2/inbox/${ROW}/done`]: () => [200, { ok: true }] });
  assert.ok(done.text.includes(`${ROW}: done`));
  const none = await callTool('inbox', { action: 'dismiss' }, {});
  assert.equal(none.isError, true);
});

// GET-1400, GET-1410: the GTM Brain, markdown files read from BRAIN.md, changed only by suggested diffs with evidence.
test('brain reads BRAIN.md and the folders, opens a file with its links and backlinks, proposes a diff, accepts by id, moves a file', async () => {
  const PROP = '55555555-5555-4555-8555-555555555555';
  const read = await callTool('brain', {}, {
    'GET /v2/gtm-brain': () => [200, { root: 'brain/BRAIN.md', personal: 'brain/people/dana.md', personal_md: '# Dana\n\nShort answers.', folders: [{ key: 'personas', count: 1, proposed: 2 }],
      text: "# Root's GTM Brain\n\n## Personas (1)\n- RevOps leader [brain/personas/revops-leader.md]" }],
  });
  assert.ok(read.text.startsWith('GTM Brain · 2 suggested updates waiting'));
  assert.ok(read.text.includes("# Root's GTM Brain"));
  assert.ok(read.text.includes("Your user's own instructions (brain/people/dana.md)"));
  const empty = await callTool('brain', {}, { 'GET /v2/gtm-brain': () => [200, { folders: [{ key: 'personas', count: 0 }], text: '' }] });
  assert.ok(empty.text.startsWith("The GTM Brain is empty. Set it up first: brain { action: 'setup' }"));
  const file = await callTool('brain', { action: 'file', path: 'brain/competitors/attio.md' }, {
    'GET /v2/gtm-brain/file': () => [200, { file: { path: 'brain/competitors/attio.md', version: 3, updated: '2026-11-18', body: '# Attio',
      links: [{ path: 'brain/objections/price.md', exists: true }, { path: 'brain/personas/cro.md', exists: false }], backlinks: [{ path: 'brain/personas/revops-leader.md' }],
      proposals: [{ id: PROP, reason: 'Named twice more', diff: [{ op: '-', text: 'mentions: 3' }, { op: '+', text: 'mentions: 5' }] }] } }],
  });
  assert.equal(file.calls[0].query.path, 'brain/competitors/attio.md');
  assert.ok(file.text.includes('Links to: brain/objections/price.md, brain/personas/cro.md (not written yet)'));
  assert.ok(file.text.includes('Linked from: brain/personas/revops-leader.md'));
  assert.ok(file.text.includes('- mentions: 3\n+ mentions: 5'));
  const p = await callTool('brain', { action: 'propose', section: 'competitors', title: 'Quillbridge', links: [{ path: 'brain/objections/price.md', label: 'Price' }], evidence: { quotes: [{ text: 'They are cheaper', label: 'Dana Whitlow, call, 4 Nov' }] }, reason: 'Named in 3 calls' }, {
    'POST /v2/gtm-brain/proposals': (c) => [201, { proposal: { id: PROP, kind: 'new', path: 'brain/competitors/quillbridge.md', title: c.body.title, diff_stat: { added: 12, removed: 0 } }, merged: false }],
  });
  assert.equal(p.calls[0].body.evidence.quotes[0].label, 'Dana Whitlow, call, 4 Nov');
  assert.deepEqual(p.calls[0].body.links, [{ path: 'brain/objections/price.md', label: 'Price' }]);
  assert.ok(p.text.includes('Suggested a new file brain/competitors/quillbridge.md (+12 −0)'));
  const rule = await callTool('brain', { action: 'propose', path: 'brain/BRAIN.md', text: '# Brain\n\n- Never pitch on the first call.' }, {
    'POST /v2/gtm-brain/proposals': () => [201, { proposal: { id: PROP, kind: 'update', path: 'brain/BRAIN.md', diff_stat: { added: 1, removed: 0 } } }],
  });
  assert.equal(rule.calls[0].body.replace, '# Brain\n\n- Never pitch on the first call.');
  const a = await callTool('brain', { action: 'accept', ids: [PROP] }, { [`POST /v2/gtm-brain/proposals/${PROP}/accept`]: () => [200, { proposal: { status: 'accepted' }, file: { path: 'brain/competitors/quillbridge.md' } }] });
  assert.ok(a.text.includes(`${PROP}: accepted (brain/competitors/quillbridge.md)`));
  const mv = await callTool('brain', { action: 'move', path: 'brain/objections/price.md', to: 'brain/objections/per-seat.md' }, { 'POST /v2/gtm-brain/file/move': (c) => [200, { path: c.body.to, links_fixed: 2 }] });
  assert.ok(mv.text.startsWith('Moved to brain/objections/per-seat.md; 2 files linking to it updated.'));
  const bad = await callTool('brain', { action: 'propose', title: 'x' }, {});
  assert.equal(bad.isError, true);
});

// GET-1744: archive is a suggestion the person accepts; what could not be included is said.
test('brain archive suggests taking files out, with the reason, and names what it left out', async () => {
  const PROP = '66666666-6666-4666-8666-666666666666';
  const r = await callTool('brain', { action: 'archive', paths: ['brain/personas/fleet-manager.md', 'brain/BRAIN.md'], reason: 'Research on another company' }, {
    'POST /v2/gtm-brain/proposals': (c) => [201, { proposal: { id: PROP, archive: { paths: c.body.paths.slice(0, 1) } }, left_out: [{ path: 'brain/BRAIN.md', why: 'fixed_file' }] }],
  });
  assert.deepEqual(r.calls[0].body, { kind: 'archive', paths: ['brain/personas/fleet-manager.md', 'brain/BRAIN.md'], reason: 'Research on another company' });
  assert.ok(r.text.startsWith('Suggested archiving 1 file. The user accepts it in the GTM Brain'));
  assert.ok(r.text.includes('- not included: brain/BRAIN.md (fixed file)'));
  const bad = await callTool('brain', { action: 'archive', paths: ['brain/personas/fleet-manager.md'] }, {});
  assert.equal(bad.isError, true, 'a reason is required');
});

// GET-1400 PR 2: the research setup for the user's own agent.
test('brain setup hands the agent the plan, proposals carry their step, steps are marked', async () => {
  const plan = await callTool('brain', { action: 'setup' }, { 'POST /v2/gtm-brain/setup': () => [200, { run_id: 'r1', steps: [{ id: 'company', status: 'pending' }], text: 'Set up the GTM Brain for Harborline' }] });
  assert.ok(plan.text.startsWith('Set up the GTM Brain for Harborline'));
  const p = await callTool('brain', { action: 'propose', step: 'competitors', section: 'competitors', title: 'Tallyline', evidence: { sources: [{ url: 'https://tallyline.example' }] } }, {
    'POST /v2/gtm-brain/proposals': () => [201, { applied: true, created: true, file: { path: 'brain/competitors/tallyline.md' } }],
  });
  assert.equal(p.calls[0].body.step, 'competitors');
  // Setup research is written into the file directly (GET-1425).
  assert.equal(p.text, 'Wrote brain/competitors/tallyline.md (from setup research). It is in the GTM Brain now.');
  const done = await callTool('brain', { action: 'setup', step: 'competitors', status: 'done' }, {
    'POST /v2/gtm-brain/setup/steps/competitors': (c) => [200, { steps: [{ id: 'company', status: 'done' }, { id: 'competitors', status: c.body.status }, { id: 'voice', status: 'pending' }], text: 'plan' }],
  });
  assert.ok(done.text.startsWith('Marked competitors done. 1 step left.'));
});

// GET-1400 PR 3: the update loop on demand.
test('brain learn runs the learning loops and lists what it suggested', async () => {
  const r = await callTool('brain', { action: 'learn' }, { 'POST /v2/gtm-brain/learn': () => [200, { proposed: 2, proposals: [
    { id: 'p1', section: 'competitors', kind: 'new', title: 'Tallyline', reason: 'New competitor: named in 3 conversations' },
    { id: 'p2', section: 'objections', kind: 'update', title: 'Security review', reason: 'Rising' }] }] });
  assert.ok(r.text.startsWith('2 new suggested updates from the learning loops.'));
  assert.ok(r.text.includes('New: Tallyline · New competitor: named in 3 conversations'));
  const none = await callTool('brain', { action: 'learn' }, { 'POST /v2/gtm-brain/learn': () => [200, { proposed: 0, proposals: [] }] });
  assert.equal(none.text, 'Nothing new from the learning loops.');
});

// GET-1434: the list read dropped `relationship`, so asking for customer calls listed every call.
test('conversations: relationship reaches the API on the list read and on search', async () => {
  const { calls } = await callTool('conversations', { relationship: 'customer' }, { 'GET /v2/conversations': () => [200, { conversations: [], has_more: false }] });
  assert.equal(calls[0].path, '/v2/conversations');
  assert.equal(calls[0].query.relationship, 'customer');
  const search = await callTool('conversations', { search: 'renewal', relationship: 'customer' }, { 'GET /v2/conversations/search': () => [200, { passages: [] }] });
  assert.equal(search.calls[0].query.relationship, 'customer');
});

test('sql: POST /v2/sql with the query and limit; rows come back as JSON, a cut result says so (GET-1616)', async () => {
  const { text, calls } = await callTool('sql', { query: 'select stage_label, count(*) from deals group by 1', limit: 2 }, {
    'POST /v2/sql': () => [200, { columns: ['stage_label', 'count'], rows: [['Discovery', 4], ['Proposal', 2]], row_count: 2, truncated: true, ms: 31 }],
  });
  assert.deepEqual(calls[0].body, { query: 'select stage_label, count(*) from deals group by 1', limit: 2 });
  assert.match(text, /^2 rows \(cut at 2; there are more/);
  assert.match(text, /\{"columns":\["stage_label","count"\],"rows":\[\["Discovery",4\],\["Proposal",2\]\]\}/);
  const refused = await callTool('sql', { query: 'select * from users' }, {
    'POST /v2/sql': () => [400, { error: 'sql_rejected', detail: '"users" is not one of the views you can read' }],
  });
  assert.equal(refused.isError, true);
  assert.match(refused.text, /"users" is not one of the views/);
  assert.deepEqual(refused.calls[0].body, { query: 'select * from users' });
});
