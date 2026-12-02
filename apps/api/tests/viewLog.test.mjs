// The Views log (GET-1220): who opened which record, page or document. What a row says for each
// kind of caller, that repeat views collapse, that a list is one row, that a failed read writes
// nothing, and that logging can never throw into a read. No database: every sink is injected.
//
// Run: cd apps/api && node --test tests/viewLog.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  viewActor, viewKindOf, isViewKind, buildViewRow, createViewCollapser, createViewLogger,
  AGENT_VIEW_CAP, COLLAPSE_MS, agentViewTargets, logAgentToolViews, AGENT_VIEW_TOOLS,
} from '../src/lib/viewLog.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const ALICE = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';
const ACME = '44444444-4444-4444-8444-444444444444';

function fakeRes(status = 200) {
  const res = new EventEmitter();
  res.statusCode = status;
  return res;
}
const appReq = (over = {}) => ({
  workspaceId: WS, internalUserId: ALICE, memberUserId: ALICE, ip: '203.0.113.9',
  baseUrl: '/api/companies', route: { path: '/:id/detail' }, headers: {}, res: fakeRes(), ...over,
});
const keyReq = (over = {}) => ({
  workspaceId: WS, apiKeyId: KEY, memberUserId: ALICE, noContent: false, clientType: 'api', isOAuth: false,
  ip: '198.51.100.7', baseUrl: '/v2/accounts', route: { path: '/:id' }, headers: {}, res: fakeRes(), ...over,
});

// ── Who ──────────────────────────────────────────────────────────────────────

test('a signed-in person in the app is a person, from the app', () => {
  assert.deepEqual(viewActor(appReq()), { actor_kind: 'person', actor_user_id: ALICE, api_key_id: null, surface: 'app' });
});

test("a person's key is an api key acting as them; MCP is its own source", () => {
  assert.deepEqual(viewActor(keyReq()), { actor_kind: 'api_key', actor_user_id: ALICE, api_key_id: KEY, surface: 'api' });
  assert.equal(viewActor(keyReq({ clientType: 'mcp' })).surface, 'mcp');
});

test('a workspace key has no person, and never the no-content stand-in', () => {
  const a = viewActor(keyReq({ noContent: true, memberUserId: '00000000-0000-0000-0000-000000000001' }));
  assert.equal(a.actor_kind, 'workspace_key');
  assert.equal(a.actor_user_id, null);
  assert.equal(a.api_key_id, KEY);
});

test('an OAuth app is an oauth_app', () => {
  assert.equal(viewActor(keyReq({ isOAuth: true })).actor_kind, 'oauth_app');
});

test('no workspace or nobody signed in: no actor', () => {
  assert.equal(viewActor({ headers: {} }), null);
  assert.equal(viewActor(null), null);
});

// ── What ─────────────────────────────────────────────────────────────────────

test('kinds: the built-ins, a custom object as record:<key>, nothing else', () => {
  for (const k of ['company', 'person', 'deal', 'document', 'page', 'meeting', 'record:projects']) assert.ok(isViewKind(k), k);
  for (const k of ['workspace', 'record:', 'record:Bad Key', '', null, 'record:a;drop']) assert.ok(!isViewKind(k), String(k));
  assert.equal(viewKindOf({ type: 'company' }), 'company');
  assert.equal(viewKindOf({ type: 'record', object: 'projects' }), 'record:projects');
  assert.equal(viewKindOf({ type: 'workspace' }), null);
  assert.equal(viewKindOf(null), null);
});

test('a row: who, what, from where, the route pattern and only the IP prefix', () => {
  const row = buildViewRow(appReq(), 'company', ACME);
  assert.equal(row.workspace_id, WS);
  assert.equal(row.actor_kind, 'person');
  assert.equal(row.actor_user_id, ALICE);
  assert.equal(row.surface, 'app');
  assert.equal(row.target_kind, 'company');
  assert.equal(row.target_id, ACME);
  assert.equal(row.route, '/api/companies/:id/detail');
  assert.equal(row.ip_prefix, '203.0');
  assert.equal(row.list_count, null);
  assert.ok(!JSON.stringify(row).includes('203.0.113.9'), 'never the full address');
});

test('a list is one row with a count and no target', () => {
  const row = buildViewRow(appReq(), 'record:projects', null, { count: 42 });
  assert.equal(row.target_id, null);
  assert.equal(row.list_count, 42);
});

test('a workspace named on the record wins when the request names none', () => {
  const row = buildViewRow(appReq({ workspaceId: undefined }), 'person', ACME, { workspaceId: WS });
  assert.equal(row.workspace_id, WS);
});

test('no row for an unknown kind, a missing actor or a missing workspace', () => {
  assert.equal(buildViewRow(appReq(), 'workspace', ACME), null);
  assert.equal(buildViewRow(appReq({ internalUserId: null, memberUserId: null }), 'company', ACME), null);
  assert.equal(buildViewRow(appReq({ workspaceId: undefined }), 'company', ACME), null);
});

// ── Collapsing ───────────────────────────────────────────────────────────────

test('the same actor opening the same thing within 10 minutes is one view', () => {
  let t = 1_000_000;
  const c = createViewCollapser({ now: () => t });
  const row = buildViewRow(appReq(), 'company', ACME);
  assert.equal(c.fresh(row), true);
  assert.equal(c.fresh(row), false);
  t += COLLAPSE_MS - 1;
  assert.equal(c.fresh(row), false);
  t += 2;
  assert.equal(c.fresh(row), true, 'after the window it counts again');
});

test('a different actor, target or source is a different view', () => {
  const c = createViewCollapser({ now: () => 0 });
  assert.equal(c.fresh(buildViewRow(appReq(), 'company', ACME)), true);
  assert.equal(c.fresh(buildViewRow(keyReq(), 'company', ACME)), true);
  assert.equal(c.fresh(buildViewRow(appReq(), 'person', ACME)), true);
  assert.equal(c.fresh(buildViewRow(appReq({ internalUserId: KEY, memberUserId: KEY }), 'company', ACME)), true);
});

test('the collapser stays bounded', () => {
  let t = 0;
  const c = createViewCollapser({ now: () => t, max: 50 });
  for (let i = 0; i < 500; i++) c.fresh({ workspace_id: WS, actor_kind: 'person', actor_user_id: ALICE, target_kind: 'company', target_id: String(i), surface: 'app' });
  assert.ok(c.size() <= 50);
});

// ── The logger: after the response, only on success, never throwing ──────────

test('a view is written after a successful response, not before', () => {
  const rows = [];
  const log = createViewLogger({ enqueue: (r) => rows.push(r) });
  const req = appReq();
  log.logView(req, 'company', ACME);
  assert.equal(rows.length, 0, 'nothing until the response is out');
  req.res.emit('finish');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].target_id, ACME);
});

test('a failed read (404, 403, 500) writes nothing', () => {
  for (const status of [403, 404, 500]) {
    const rows = [];
    const log = createViewLogger({ enqueue: (r) => rows.push(r) });
    const req = appReq({ res: fakeRes(status) });
    log.logView(req, 'company', ACME);
    req.res.emit('finish');
    assert.equal(rows.length, 0, String(status));
  }
});

test('opening twice in a row writes one row', () => {
  const rows = [];
  const log = createViewLogger({ enqueue: (r) => rows.push(r), now: () => 5 });
  for (let i = 0; i < 3; i++) {
    const req = appReq();
    log.logView(req, 'company', ACME);
    req.res.emit('finish');
  }
  assert.equal(rows.length, 1);
});

test('logging never throws into a read: a broken sink, a broken request, a bad id', () => {
  const log = createViewLogger({ enqueue: () => { throw new Error('db down'); }, logger: { error() {} } });
  const req = appReq();
  assert.doesNotThrow(() => log.logView(req, 'company', ACME));
  assert.doesNotThrow(() => req.res.emit('finish'));
  assert.doesNotThrow(() => log.logView(null, 'company', ACME));
  assert.doesNotThrow(() => log.logView({ get res() { throw new Error('boom'); } }, 'company', ACME));
  assert.doesNotThrow(() => log.logView(appReq(), 'company', { not: 'an id' }));
  assert.equal(log.logView(appReq(), 'nonsense', ACME), false);
});

test('a request with no response object writes straight away', () => {
  const rows = [];
  const log = createViewLogger({ enqueue: (r) => rows.push(r) });
  log.logView(appReq({ res: undefined }), 'document', 'doc-1');
  assert.equal(rows.length, 1);
});

// ── The in-app agent ─────────────────────────────────────────────────────────

test('the agent: one row per record a read tool opened, as the agent, for the person asking', () => {
  const rows = [];
  const log = createViewLogger({ enqueue: (r) => rows.push(r) });
  log.logAgentViews({ workspaceId: WS, userId: ALICE, tool: 'get_account', targets: [{ kind: 'company', id: ACME }] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].actor_kind, 'agent');
  assert.equal(rows[0].actor_user_id, ALICE);
  assert.equal(rows[0].surface, 'agent');
  assert.equal(rows[0].route, 'agent:get_account');
  assert.equal(rows[0].ip_prefix, null);
});

test('the agent is capped per call: past the cap the rest is one list row', () => {
  const rows = [];
  const log = createViewLogger({ enqueue: (r) => rows.push(r) });
  const targets = Array.from({ length: AGENT_VIEW_CAP + 15 }, (_, i) => ({ kind: 'person', id: `p-${i}` }));
  log.logAgentViews({ workspaceId: WS, userId: ALICE, tool: 'query', targets });
  assert.equal(rows.length, AGENT_VIEW_CAP + 1);
  const rest = rows.at(-1);
  assert.equal(rest.target_id, null);
  assert.equal(rest.list_count, 15);
});

test('the agent: a list read is one row; nothing to log is nothing; never throws', () => {
  const rows = [];
  const log = createViewLogger({ enqueue: (r) => rows.push(r) });
  log.logAgentViews({ workspaceId: WS, userId: ALICE, tool: 'query', list: { kind: 'person', count: 120 } });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].list_count, 120);
  log.logAgentViews({ workspaceId: WS, userId: ALICE, tool: 'query', targets: [] });
  assert.equal(rows.length, 1);
  assert.doesNotThrow(() => log.logAgentViews(null));
  assert.doesNotThrow(() => log.logAgentViews({ workspaceId: null, tool: 'x', targets: [{ kind: 'company', id: ACME }] }));
});

// ── What each agent read tool opened ─────────────────────────────────────────

test('agent tools: the record, the account, the document or the call each one opened', () => {
  assert.deepEqual(agentViewTargets('get_account', { entity_id: ACME, type: 'company', claims: {} }).targets, [{ kind: 'company', id: ACME }]);
  assert.deepEqual(agentViewTargets('get_account', { entity_id: ALICE, type: 'person' }).targets, [{ kind: 'person', id: ALICE }]);
  assert.deepEqual(agentViewTargets('get_context', { entity: { id: ACME, type: 'company' } }).targets, [{ kind: 'company', id: ACME }]);
  assert.deepEqual(agentViewTargets('read_intelligence', { account_id: ACME, intelligence: '...' }).targets, [{ kind: 'company', id: ACME }]);
  assert.deepEqual(agentViewTargets('read_document', { document_id: 'd1', source: 'docs', source_ref: 'doc://d1' }).targets, [{ kind: 'document', id: 'd1' }]);
  assert.deepEqual(agentViewTargets('read_document', { document_id: 'n1', source: 'fireflies', source_ref: 'source://fireflies/abc' }).targets, [{ kind: 'meeting', id: 'source://fireflies/abc' }]);
  assert.deepEqual(agentViewTargets('list_documents', { documents: [{}, {}, {}] }).list, { kind: 'document', count: 3 });
  assert.deepEqual(agentViewTargets('query', { returned: 7, items: [] }, { scope: { type: 'company' } }).list, { kind: 'company', count: 7 });
});

test('agent tools: a refusal, an error, a redacted account or a repeat read opens nothing', () => {
  for (const out of [null, { error: 'entity_not_found' }, { redacted: true, error: 'no_access' }, { already_read: true }]) {
    assert.deepEqual(agentViewTargets('get_account', out).targets, []);
  }
  assert.deepEqual(agentViewTargets('query', { returned: 0, items: [] }), { targets: [] });
  assert.deepEqual(agentViewTargets('record', { ok: true }), { targets: [] });
});

test('logAgentToolViews: a read tool is logged, a write tool is not, a broken result never throws', () => {
  const rows = [];
  const log = createViewLogger({ enqueue: (r) => rows.push(r) });
  logAgentToolViews({ workspaceId: WS, userId: ALICE, tool: 'get_account', output: { entity_id: ACME, type: 'company' } }, log);
  logAgentToolViews({ workspaceId: WS, userId: ALICE, tool: 'record', output: { entity_id: ACME, type: 'company' } }, log);
  assert.equal(rows.length, 1);
  assert.doesNotThrow(() => logAgentToolViews({ workspaceId: WS, tool: 'get_account', output: { get entity_id() { throw new Error('x'); } } }, log));
  assert.ok(AGENT_VIEW_TOOLS.includes('read_document'));
});
