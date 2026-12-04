// The GTM brain's public API (/v2/brain, /v2/brains), open source since GET-1722. The harness is
// publicApiOrg.test.mjs's (apps/api/tests), where these tests lived before Brains left the
// open-source edition.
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
const { brainV2Router, brainsV2Router } = await import('../src/routes/v2/brains.mjs');
const { icpV2Router } = await import('../src/routes/v2/icp.mjs');
const { usageV2Router, groupOps } = await import('../src/routes/v2/usage.mjs');
const { workflowsV2Router } = await import('../src/routes/v2/workflows.mjs');
const { workspaceStatusV2Router } = await import('../src/routes/v2/workspaceStatus.mjs');
const { apiUsageBody } = await import('../src/routes/api/usage.mjs');
const { getSupabaseClient } = await import('@useroothq/core');
const { periodStartFor } = await import('../src/lib/plans.mjs');
const { HAS_HOSTED } = await import('../src/lib/hosted.mjs');
const { hasLearnedIcpScorer } = await import('@useroothq/core');
// An open-source build is self-hosted whatever SELF_HOSTED says (GET-754), and there the email
// invite is closed (teammates join over the CLI): 402 invite_requires_team_plan.
const assertSelfHostInviteClosed = (r) => {
  assert.equal(r.status, 402);
  assert.equal(r.body.error, 'invite_requires_team_plan');
};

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
app.use('/v2/brain', brainV2Router);
app.use('/v2/brains', brainsV2Router);
app.use('/v2/icp', icpV2Router);
app.use('/v2/usage', usageV2Router);
app.use('/v2/workflows', workflowsV2Router);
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
    subscriptions: [],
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

test('brain: /v2/brain is the GTM brain through the same handlers as /v2/brains/gtm', async () => {
  const a = await call('GET', '/v2/brain/search');
  const b = await call('GET', '/v2/brains/gtm/search');
  assert.equal(a.status, 400);
  assert.deepEqual(a.body, b.body);
  assert.equal(a.body.error, 'q_required');
  assert.equal(tables.brains.length, 1);
  assert.equal(tables.brains[0].slug, 'gtm');

  const p = await call('GET', '/v2/brain/page');
  assert.equal(p.status, 400);
  assert.equal(p.body.error, 'path_required');

  const u = await call('GET', '/v2/brain/search?q=x&slug=other');
  assert.equal(u.status, 400);
  assert.equal(u.body.error, 'unknown_query_param');
  assert.deepEqual(u.body.supported, ['q']);
});

// ── ICP ──────────────────────────────────────────────────────────────────────
