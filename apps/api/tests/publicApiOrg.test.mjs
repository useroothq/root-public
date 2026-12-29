// The public API, organization half: /v2/members, /v2/icp, /v2/usage,
// and the usage block on /v2/workspace/whoami.
//
// Same harness as publicApiCore.test.mjs: every route runs end to end through Express against an
// in-process fake PostgREST (globalThis.fetch answers the Supabase REST calls from in-memory
// tables), so the tests pin the real query-builder calls. No network, no database. Auth is a
// stand-in middleware setting what verifyApiKey sets: workspace, scope, the key's person.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
delete process.env.SELF_HOSTED;              // cloud: the invite flow's plan gate is live
delete process.env.RESEND_API_KEY;           // no email provider: invites return the link
delete process.env.STRIPE_SECRET_KEY;
process.env.ENCRYPTION_KEY = 'a'.repeat(64);

const { default: express } = await import('express');
const { membersV2Router } = await import('../src/routes/v2/members.mjs');
const { icpV2Router } = await import('../src/routes/v2/icp.mjs');
const { usageV2Router, groupOps } = await import('../src/routes/v2/usage.mjs');
const { workspaceStatusV2Router } = await import('../src/routes/v2/workspaceStatus.mjs');
const { apiUsageBody } = await import('../src/routes/api/usage.mjs');
const { getSupabaseClient } = await import('@useroothq/core');
const { periodStartFor } = await import('../src/lib/plans.mjs');
const { HAS_HOSTED } = await import('../src/lib/hosted.mjs');
const { hasLearnedIcpScorer } = await import('@useroothq/core');

// ── fake PostgREST (as publicApiCore.test.mjs) ───────────────────────────────
let tables = {};

const unquote = (v) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);
function cmp(a, b) {
  const da = Date.parse(a), db = Date.parse(b);
  if (typeof a === 'string' && Number.isFinite(da) && Number.isFinite(db) && /\d{4}-\d{2}-\d{2}/.test(a)) return da - db;
  if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b);
  return a < b ? -1 : a > b ? 1 : 0;
}
function test1(row, col, expr) {
  if (expr.startsWith('not.')) return !test1(row, col, expr.slice(4));
  const dot = expr.indexOf('.');
  const op = expr.slice(0, dot);
  const raw = unquote(expr.slice(dot + 1));
  const v = row[col];
  switch (op) {
    case 'eq': return v != null && String(v) === raw;
    case 'neq': return String(v) !== raw;
    case 'is': return raw === 'null' ? v == null : String(v) === raw;
    case 'in': return raw.replace(/^\(|\)$/g, '').split(',').map(unquote).includes(String(v));
    case 'gte': return v != null && cmp(v, raw) >= 0;
    case 'gt': return v != null && cmp(v, raw) > 0;
    case 'lte': return v != null && cmp(v, raw) <= 0;
    case 'lt': return v != null && cmp(v, raw) < 0;
    case 'like': return v != null && new RegExp('^' + raw.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*') + '$').test(String(v));
    default: return true;
  }
}
function splitTop(s) {
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++; if (ch === ')') depth--;
    if (ch === ',' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}
function orMatch(row, expr) {
  return splitTop(expr.replace(/^\(|\)$/g, '')).some((part) => {
    const i = part.indexOf('.');
    return test1(row, part.slice(0, i), part.slice(i + 1));
  });
}
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns']);
function filterRows(rows, params) {
  return rows.filter((r) => {
    for (const [k, v] of params) {
      if (RESERVED.has(k)) continue;
      if (k === 'or') { if (!orMatch(r, v)) return false; continue; }
      if (k.includes('->')) continue; // json-path filters: not modelled
      if (!test1(r, k, v)) return false;
    }
    return true;
  });
}
function orderRows(rows, spec) {
  if (!spec) return rows;
  const keys = spec.split(',').map((s) => { const [col, dir = 'asc', nulls] = s.split('.'); return { col, desc: dir === 'desc', nullsLast: nulls ? nulls === 'nullslast' : dir === 'desc' ? false : true }; });
  return [...rows].sort((a, b) => {
    for (const k of keys) {
      const av = a[k.col], bv = b[k.col];
      if (av == null && bv == null) continue;
      if (av == null) return k.nullsLast ? 1 : -1;
      if (bv == null) return k.nullsLast ? -1 : 1;
      const c = cmp(av, bv);
      if (c) return k.desc ? -c : c;
    }
    return 0;
  });
}
let idN = 0;
let rpcCalls = [];
async function fakeSupabase(url, init = {}) {
  const u = new URL(url);
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || {});
  const json = (body, status = 200, extra = {}) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...extra } });
  if (u.pathname.startsWith('/rest/v1/rpc/')) { rpcCalls.push(u.pathname.slice('/rest/v1/rpc/'.length)); return json(null); }
  const table = u.pathname.replace('/rest/v1/', '');
  tables[table] ??= [];
  const params = [...u.searchParams.entries()];
  const wantsObject = (headers.get('accept') || '').includes('vnd.pgrst.object');
  const prefer = headers.get('prefer') || '';
  if (method === 'GET' || method === 'HEAD') {
    let rows = orderRows(filterRows(tables[table], params), u.searchParams.get('order'));
    const total = rows.length;
    const off = parseInt(u.searchParams.get('offset') || '0', 10);
    const lim = u.searchParams.get('limit');
    rows = rows.slice(off, lim != null ? off + parseInt(lim, 10) : undefined);
    if (wantsObject) return rows.length === 1 ? json(rows[0]) : json({ code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }, 406);
    return json(method === 'HEAD' ? undefined : rows, 200, { 'content-range': `${off}-${off + rows.length - 1}/${total}` });
  }
  const body = init.body ? JSON.parse(init.body) : null;
  if (method === 'POST') {
    const now = new Date().toISOString();
    const list = (Array.isArray(body) ? body : [body]).map((r) => ({ id: r.id ?? `gen-${++idN}`, created_at: r.created_at ?? now, ...r }));
    tables[table].push(...list);
    const ret = prefer.includes('return=representation') ? list : undefined;
    if (wantsObject) return json(list[0], 201);
    return json(ret ?? null, 201);
  }
  if (method === 'PATCH') {
    const hit = filterRows(tables[table], params);
    for (const r of hit) Object.assign(r, body);
    if (wantsObject) return hit.length === 1 ? json(hit[0]) : json({ code: 'PGRST116', message: 'no rows' }, 406);
    return json(prefer.includes('return=representation') ? hit : null, 200);
  }
  if (method === 'DELETE') {
    const hit = new Set(filterRows(tables[table], params));
    tables[table] = tables[table].filter((r) => !hit.has(r));
    return json(null, 200);
  }
  return json(null);
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const s = String(url);
  if (s.startsWith('http://fake-supabase.test')) return fakeSupabase(s, init);
  if (s.includes('127.0.0.1')) return realFetch(url, init);
  throw new Error(`unexpected network call in test: ${s}`);
};

// ── app under test ───────────────────────────────────────────────────────────
const WS = '11111111-1111-4111-8111-111111111111';
const TEAM = 'team-1';
const FOUNDER = 'aaaaaaaa-0000-4000-8000-000000000001';
const ADMIN = 'aaaaaaaa-0000-4000-8000-000000000002';
const MEMBER = 'aaaaaaaa-0000-4000-8000-000000000003';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000004';

const app = express();
app.use(express.json());
// Stand-in for verifyApiKey: x-test-scope admin (workspace key, no person) | member | admin-bound.
app.use((req, _res, next) => {
  req.workspaceId = WS;
  const scope = req.get('x-test-scope') || 'admin';
  req.viewerScope = scope === 'admin-bound' ? 'admin' : scope;
  req.memberUserId = scope === 'member' ? MEMBER : scope === 'admin-bound' ? ADMIN : null;
  req.isApiKeyAuth = true;
  req.apiKeyId = 'key-1';
  next();
});
app.use('/v2/members', membersV2Router);
app.use('/v2/icp', icpV2Router);
app.use('/v2/usage', usageV2Router);
app.use('/v2/workspace', workspaceStatusV2Router);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });
const call = async (method, path, body, scope = 'admin') => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', 'x-test-scope': scope }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
};

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();

beforeEach(() => {
  rpcCalls = [];
  tables = {
    workspaces: [{ id: WS, team_id: TEAM, name: 'Acme GTM', onboarding_activated_at: null }],
    teams: [{ id: TEAM, name: 'Acme' }],
    // An old Custom team: level 5 since GET-1445.
    subscriptions: [{ id: 'sub1', team_id: TEAM, plan_id: 'custom', plan_name: 'custom', status: 'active' }],
    users: [
      { id: FOUNDER, name: 'Fran Founder', email: 'fran@acme.com', team_id: TEAM },
      { id: ADMIN, name: 'Ada Admin', email: 'ada@acme.com', team_id: TEAM },
      { id: MEMBER, name: 'Mo Member', email: 'mo@acme.com', team_id: TEAM },
      { id: OTHER, name: 'Oli Other', email: 'oli@acme.com', team_id: TEAM },
    ],
    team_members: [
      { id: 'tm1', team_id: TEAM, user_id: FOUNDER, role: 'founder' },
      { id: 'tm2', team_id: TEAM, user_id: ADMIN, role: 'admin' },
      { id: 'tm3', team_id: TEAM, user_id: MEMBER, role: 'member' },
      { id: 'tm4', team_id: TEAM, user_id: OTHER, role: 'member' },
    ],
    workspace_members: [
      { workspace_id: WS, user_id: FOUNDER, role: 'owner', users: null },
      { workspace_id: WS, user_id: ADMIN, role: 'admin' },
      { workspace_id: WS, user_id: MEMBER, role: 'member' },
      { workspace_id: WS, user_id: OTHER, role: 'member' },
    ],
    team_invitations: [],
    audit_log: [],
    agent_routines: [],
    agent_routine_runs: [],
    documents: [],
    workspace_system_log: [],
    foundations: [],
    brains: [],
  };
});

// ── Members ──────────────────────────────────────────────────────────────────

test('members: GET /v2/members is the roster', async () => {
  const a = await call('GET', '/v2/members');
  assert.equal(a.status, 200);
  assert.equal(a.body.count, 4);
  const m = await call('GET', '/v2/members?role=admin');
  assert.equal(m.status, 400);
  assert.equal(m.body.error, 'unknown_query_param');
  assert.deepEqual(m.body.supported, []);
});

test('members: invite and remove are admin-key only', async () => {
  const inv = await call('POST', '/v2/members', { email: 'new@acme.com' }, 'member');
  assert.equal(inv.status, 403);
  assert.equal(inv.body.error, 'admin_key_required');
  const del = await call('DELETE', `/v2/members/${OTHER}`, null, 'member');
  assert.equal(del.status, 403);
  assert.equal(del.body.error, 'admin_key_required');
  assert.equal(tables.team_invitations.length, 0);
  assert.equal(tables.team_members.length, 4);
});

test('members: an admin key invites through the app flow, from the founder', async () => {
  const r = await call('POST', '/v2/members', { email: '  New@Acme.com ', role: 'viewer' });
  assert.equal(r.status, 201);
  assert.equal(r.body.invitation.email, 'new@acme.com');
  assert.equal(r.body.invitation.role, 'viewer');
  assert.equal(r.body.invitation.status, 'pending');
  assert.equal(r.body.email_sent, false);
  assert.equal(r.body.email_error, 'not_configured');
  assert.match(r.body.invite_link, /accept-invitation\?token=[0-9a-f]{64}$/);
  assert.equal(tables.team_invitations.length, 1);
  assert.equal(tables.team_invitations[0].invited_by_user_id, FOUNDER);
  assert.equal(tables.team_invitations[0].team_id, TEAM);

  const dup = await call('POST', '/v2/members', { email: 'new@acme.com' });
  assert.equal(dup.status, 400);
  assert.equal(dup.body.error, 'invitation_already_exists');
});

test('members: unlimited teammates on every plan, and with no plan too: a fifth person is invited (GET-1445)', async () => {
  for (const subscriptions of [[], [{ id: 'sub1', team_id: TEAM, plan_id: 'level_1', status: 'active' }]]) {
    tables.subscriptions = subscriptions;
    tables.team_invitations = [];
    const r = await call('POST', '/v2/members', { email: 'fifth@acme.com' });
    assert.equal(r.status, 201, JSON.stringify(r.body));
    assert.equal(tables.team_invitations.length, 1);
  }
});

test('members: invite validation — role, email; a person-bound admin key invites as that person', async () => {
  const owner = await call('POST', '/v2/members', { email: 'x@acme.com', role: 'owner' });
  assert.equal(owner.status, 400);
  assert.equal(owner.body.error, 'invalid_role');
  assert.deepEqual(owner.body.supported, ['admin', 'member', 'viewer']);
  const bad = await call('POST', '/v2/members', { email: 'not-an-email' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_email_format');
  const none = await call('POST', '/v2/members', {});
  assert.equal(none.body.error, 'email_required');

  const bound = await call('POST', '/v2/members', { email: 'y@acme.com' }, 'admin-bound');
  assert.equal(bound.status, 201);
  assert.equal(tables.team_invitations[0].invited_by_user_id, ADMIN);

  // The bound person lost admin: the key can no longer invite.
  tables.team_members.find(m => m.user_id === ADMIN).role = 'member';
  const lost = await call('POST', '/v2/members', { email: 'z@acme.com' }, 'admin-bound');
  assert.equal(lost.status, 403);
  assert.equal(lost.body.error, 'insufficient_permissions');
});

test('members: remove — the safe rules, then the member is gone from team and workspace', async () => {
  const founder = await call('DELETE', `/v2/members/${FOUNDER}`);
  assert.equal(founder.status, 400);
  assert.equal(founder.body.error, 'cannot_remove_founder');
  const self = await call('DELETE', `/v2/members/${ADMIN}`, null, 'admin-bound');
  assert.equal(self.status, 400);
  assert.equal(self.body.error, 'cannot_remove_self');
  const ghost = await call('DELETE', '/v2/members/bbbbbbbb-0000-4000-8000-000000000009');
  assert.equal(ghost.status, 404);
  assert.equal(ghost.body.error, 'member_not_found');

  const ok = await call('DELETE', `/v2/members/${OTHER}`);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body, { removed: true, user_id: OTHER });
  assert.ok(!tables.team_members.some(m => m.user_id === OTHER));
  assert.ok(!tables.workspace_members.some(m => m.user_id === OTHER));
  assert.equal(tables.audit_log.at(-1)?.action, 'member.removed');
});

test('members: never removes the last founder/owner/admin', async () => {
  tables.team_members = tables.team_members.filter(m => m.role !== 'founder');
  const r = await call('DELETE', `/v2/members/${ADMIN}`);
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'cannot_remove_last_admin');
  assert.ok(tables.team_members.some(m => m.user_id === ADMIN));
});

// ── Brain ────────────────────────────────────────────────────────────────────

test('icp: GET returns the foundation and the model status; PUT validates the body', async () => {
  tables.foundations.push({ workspace_id: WS, kind: 'icp', title: 'ICP', body_md: '# ICP\nSeries A SaaS', source: 'root', file_path: null, version: 3, synced_at: null, updated_at: '2026-09-01T00:00:00Z' });
  const r = await call('GET', '/v2/icp');
  assert.equal(r.status, 200);
  assert.equal(r.body.icp.body_md, '# ICP\nSeries A SaaS');
  assert.equal(r.body.icp.version, 3);
  assert.equal(typeof r.body.model.has_model, 'boolean');
  assert.ok(Array.isArray(r.body.model.signals));

  const bad = await call('PUT', '/v2/icp', { body_md: '   ' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'body_md_required');

  const extra = await call('GET', '/v2/icp?kind=icp');
  assert.equal(extra.status, 400);
  assert.equal(extra.body.error, 'unknown_query_param');
});

test("icp: PUT /v2/icp/scorer 'root' needs the learned scorer; 'external' always works", async () => {
  const ext = await call('PUT', '/v2/icp/scorer', { scorer: 'external' });
  assert.equal(ext.status, 200);
  assert.equal(ext.body.scorer, 'external');

  const root = await call('PUT', '/v2/icp/scorer', { scorer: 'root' });
  if (hasLearnedIcpScorer()) {
    assert.equal(root.status, 200);
    assert.deepEqual(root.body, { scorer: 'root', source: 'workspace' });
  } else {
    // The open-source build has no learned scorer (GET-754 slice 8): refused, nothing switched on.
    assert.equal(root.status, 403);
    assert.equal(root.body.error, 'cloud_only_feature');
    assert.equal(root.body.feature, 'icpScoring');
    const now = await call('GET', '/v2/icp/scorer');
    assert.equal(now.body.scorer, 'external');
  }
});

test('icp: POST /v2/icp/closed-deals is the record_closed_deals handler', async () => {
  const r = await call('POST', '/v2/icp/closed-deals', { won: [], lost: [] });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'need_more_deals');
});

test('closed deals train the ICP: a member key is refused (GET-1121)', async () => {
  for (const path of ['/v2/icp/closed-deals']) {
    const r = await call('POST', path, { won: ['a.com'], lost: [] }, 'member');
    assert.equal(r.status, 403, path);
    assert.equal(r.body.error, 'admin_key_required', path);
  }
});

// ── Usage ────────────────────────────────────────────────────────────────────

function seedOps() {
  const inPeriod = new Date(Math.max(periodStartFor(null).getTime() + 3600_000, Date.now() - 3600_000)).toISOString();
  const before = new Date(periodStartFor(null).getTime() - 86400000).toISOString();
  tables.agent_routines.push({ id: 'r-brief', workspace_id: WS, name: 'Morning brief', trigger_kind: 'clock', enabled: true });
  tables.workspace_system_log.push(
    { id: 'l1', workspace_id: WS, source: 'mcp', event_type: 'v2.context', billable_ops: 1, occurred_at: inPeriod },
    { id: 'l2', workspace_id: WS, source: 'mcp', event_type: 'v2.query', billable_ops: 1, occurred_at: inPeriod },
    { id: 'l3', workspace_id: WS, source: 'sdk', event_type: 'v2.account.get', billable_ops: 1, occurred_at: inPeriod },
    { id: 'l4', workspace_id: WS, source: 'sdk', event_type: 'v2.observations.write', billable_ops: 1, occurred_at: inPeriod },
    { id: 'l5', workspace_id: WS, source: 'schedule', event_type: 'routine.run', billable_ops: 1, occurred_at: inPeriod, metadata: { routine_id: 'r-brief' } },
    { id: 'l6', workspace_id: WS, source: 'api', event_type: 'enrichment_run', billable_ops: 0, occurred_at: inPeriod },
    { id: 'l7', workspace_id: WS, source: 'mcp', event_type: 'v2.context', billable_ops: 1, occurred_at: before },
  );
}

test('usage: GET /v2/usage carries the billing panel numbers (parity with /api/usage)', async () => {
  seedOps();
  const r = await call('GET', '/v2/usage');
  assert.equal(r.status, 200);
  const panel = await apiUsageBody(getSupabaseClient(), { id: TEAM }, null);
  assert.deepEqual(r.body.plan, { id: panel.plan, name: panel.planName });
  assert.equal(r.body.self_hosted, panel.selfHosted);
  assert.equal(r.body.period.start, panel.aiCredits.periodStart);
  assert.ok(Date.parse(r.body.period.end) > Date.parse(r.body.period.start));
  // The retrieval and active-account meters are gone (GET-1444).
  assert.equal(r.body.ops, undefined);
  assert.equal(r.body.active_accounts, undefined);
  // The two meters (GET-1446), the same numbers the panel shows.
  assert.equal(r.body.usage.used_usd, panel.usage.usedUsd);
  assert.equal(r.body.usage.left_usd, panel.usage.remainingUsd);
  assert.equal(r.body.usage.included_usd, panel.usage.includedUsd);
  assert.equal(r.body.usage.paused, panel.usage.paused);
  assert.equal(r.body.credits.used, panel.credits.used);
  assert.equal(r.body.credits.left, panel.credits.remaining);
  assert.equal(r.body.credits.included, panel.credits.included);
  assert.equal(r.body.credits.paused, panel.credits.paused);
  assert.deepEqual(Object.keys(r.body.usage.by_category), ['reading', 'backfill', 'workflows', 'brain', 'signals']);
  assert.equal(r.body.enrichments, undefined, 'enrichment spends data credits now');

  const extra = await call('GET', '/v2/usage?team=x');
  assert.equal(extra.status, 400);
  assert.equal(extra.body.error, 'unknown_query_param');
});

test('usage: whoami carries the budget block, from the same read', async () => {
  seedOps();
  const r = await call('GET', '/v2/workspace/whoami');
  assert.equal(r.status, 200);
  const u = (await call('GET', '/v2/usage')).body;
  assert.deepEqual(Object.keys(r.body.usage).sort(), ['conversations_left', 'conversations_paused', 'credits_left', 'credits_paused', 'period_end', 'period_start', 'plan', 'usage_left_usd', 'usage_paused'].sort());
  assert.equal(r.body.usage.plan, u.level?.id ?? (u.trial ? 'trial' : u.plan.id));
  assert.equal(r.body.usage.usage_left_usd, u.usage.unlimited ? null : u.usage.left_usd);
  assert.equal(r.body.usage.period_start, u.period.start);
  assert.equal(r.body.usage.period_end, u.period.end);
  assert.equal(r.body.usage.credits_left, u.credits.unlimited ? null : u.credits.left);
  assert.equal(r.body.workspace.id, WS);
});

test('usage: breakdown by source, workflow and day; billed_total counts the retrievals', async () => {
  seedOps();
  const used = 3; // three retrievals this period

  const s = await call('GET', '/v2/usage/breakdown?by=source');
  assert.equal(s.status, 200);
  assert.equal(s.body.by, 'source');
  assert.equal(s.body.total, 5);           // every weighted op this period (enrichment is weight 0)
  assert.equal(s.body.billed_total, used); // the retrieval meter
  const mcp = s.body.rows.find(x => x.key === 'mcp');
  assert.deepEqual(mcp, { key: 'mcp', label: 'MCP', ops: 2, billed_ops: 2 });
  assert.equal(s.body.rows.find(x => x.key === 'schedule').label, 'Scheduled workflows');

  const w = await call('GET', '/v2/usage/breakdown?by=workflow');
  assert.deepEqual(w.body.rows.find(x => x.key === 'r-brief'), { key: 'r-brief', label: 'Morning brief', ops: 1, billed_ops: 0 });
  assert.equal(w.body.rows.find(x => x.key === null).label, 'Not from a workflow');

  const d = await call('GET', `/v2/usage/breakdown?by=day&from=${encodeURIComponent(daysAgo(400 - 1))}`);
  assert.equal(d.status, 200);
  assert.equal(d.body.total, 6);           // the earlier-period op now inside the window
  assert.ok(d.body.rows.every(x => /^\d{4}-\d{2}-\d{2}$/.test(x.key)));

  const bad = await call('GET', '/v2/usage/breakdown?by=model');
  assert.equal(bad.status, 400);
  assert.equal(bad.body.error, 'invalid_by');
  assert.deepEqual(bad.body.supported, ['source', 'workflow', 'day']);
  const badFrom = await call('GET', '/v2/usage/breakdown?from=yesterday');
  assert.equal(badFrom.body.error, 'invalid_from');
  const range = await call('GET', `/v2/usage/breakdown?from=${encodeURIComponent(daysAgo(1))}&to=${encodeURIComponent(daysAgo(3))}`);
  assert.equal(range.body.error, 'invalid_range');
  const unk = await call('GET', '/v2/usage/breakdown?group=source');
  assert.equal(unk.body.error, 'unknown_query_param');
  assert.deepEqual(unk.body.supported, ['by', 'from', 'to']);
});

test('usage: groupOps sums weights, keys routine runs by their routine', () => {
  const g = groupOps([
    { source: 'mcp', event_type: 'v2.context', billable_ops: 2, occurred_at: '2026-09-01T01:00:00Z' },
    { source: 'schedule', event_type: 'routine.run', billable_ops: 1, occurred_at: '2026-09-02T01:00:00Z', routine_id: 'r1' },
    { source: 'api', event_type: 'enrichment_run', billable_ops: 0, occurred_at: '2026-09-02T01:00:00Z' },
  ], 'workflow');
  assert.equal(g.total, 3);
  assert.equal(g.billed_total, 2);
  assert.deepEqual(g.rows.map(r => r.key), [null, 'r1']);
});

