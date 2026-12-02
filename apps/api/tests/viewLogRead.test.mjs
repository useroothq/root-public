// The Views tab's read (GET-1220): owners and admins only, a teammate's personal record reads as
// "a private record", filters, paging, an empty list before the migration, and the CSV.
// Supabase is faked; no database is involved.
//
// Run: cd apps/api && node --test tests/viewLogRead.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseViewsQuery, loadViews, viewsCsv, actorLabel, targetLabel } from '../src/lib/viewLogRead.mjs';
import { makeViewsHandler } from '../src/routes/api/viewLog.mjs';

const WS = '11111111-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const MATE = '33333333-3333-4333-8333-333333333333';
const KEY = '44444444-4444-4444-8444-444444444444';
const HARBOR = '55555555-5555-4555-8555-555555555555';
const SECRET = '66666666-6666-4666-8666-666666666666';
const DOC_OPEN = '77777777-7777-4777-8777-777777777777';
const DOC_MINE_ONLY = '88888888-8888-4888-8888-888888888888';
const PROJECT = '99999999-9999-4999-8999-999999999999';

function fakeSupabase(tables = {}) {
  const calls = [];
  return {
    calls,
    from(table) {
      const q = { table, filters: [], orders: [], limit: null };
      calls.push(q);
      const b = {
        select(c) { q.select = c; return b; },
        eq(c, v) { q.filters.push(['eq', c, v]); return b; },
        in(c, v) { q.filters.push(['in', c, v]); return b; },
        is(c, v) { q.filters.push(['is', c, v]); return b; },
        lt(c, v) { q.filters.push(['lt', c, v]); return b; },
        or(v) { q.filters.push(['or', v]); return b; },
        order(c, o) { q.orders.push([c, o]); return b; },
        limit(n) { q.limit = n; return b; },
        then(res, rej) {
          const v = tables[table];
          let out = typeof v === 'function' ? v(q) : v ?? { data: [], error: null };
          // Apply `in` filters, so a lookup answers only for what it asked.
          if (Array.isArray(out.data)) {
            for (const [op, c, val] of q.filters) if (op === 'in') out = { ...out, data: out.data.filter((r) => val.includes(r[c])) };
          }
          return Promise.resolve(out).then(res, rej);
        },
      };
      return b;
    },
  };
}

const LOG = [
  { id: 5, at: '2026-11-08T10:05:00Z', actor_kind: 'person', actor_user_id: MATE, api_key_id: null, surface: 'app', target_kind: 'company', target_id: HARBOR, list_count: null, route: '/api/companies/:id/detail' },
  { id: 4, at: '2026-11-08T10:04:00Z', actor_kind: 'api_key', actor_user_id: MATE, api_key_id: KEY, surface: 'mcp', target_kind: 'person', target_id: SECRET, list_count: null, route: '/v2/accounts/:id' },
  { id: 3, at: '2026-11-08T10:03:00Z', actor_kind: 'agent', actor_user_id: ADMIN, api_key_id: null, surface: 'agent', target_kind: 'document', target_id: DOC_OPEN, list_count: null, route: 'agent:read_document' },
  { id: 2, at: '2026-11-08T10:02:00Z', actor_kind: 'person', actor_user_id: MATE, api_key_id: null, surface: 'app', target_kind: 'document', target_id: DOC_MINE_ONLY, list_count: null, route: '/v2/wiki/:id' },
  { id: 1, at: '2026-11-08T10:01:00Z', actor_kind: 'workspace_key', actor_user_id: null, api_key_id: KEY, surface: 'api', target_kind: 'record:projects', target_id: null, list_count: 42, route: '/v2/fields/records/:object' },
];

const db = (over = {}) => fakeSupabase({
  view_log: { data: LOG, error: null },
  entity_list_rows: { data: [{ entity_id: HARBOR, name: 'Harborline' }, { entity_id: SECRET, name: 'Quiet Person' }], error: null },
  claims: { data: [{ entity_id: PROJECT, value: { value: 'Lumen rollout' } }], error: null },
  workspace_context_files: { data: [
    { id: DOC_OPEN, title: 'Pricing notes', visibility: 'workspace', created_by: MATE, shared_user_ids: [] },
    { id: DOC_MINE_ONLY, title: 'My private draft', visibility: 'boxes', created_by: MATE, shared_user_ids: [] },
  ], error: null },
  documents: { data: [], error: null },
  users: { data: [{ id: ADMIN, name: 'Ada Admin' }, { id: MATE, name: 'Fern Teammate' }], error: null },
  api_keys: { data: [{ id: KEY, name: 'Laptop agent' }], error: null },
  workspace_members: { data: [{ user_id: ADMIN }, { user_id: MATE }], error: null },
  ...over,
});

// ── Query ────────────────────────────────────────────────────────────────────

test('parse: filters, defaults and refusals', () => {
  const ok = parseViewsQuery({ actor: `user:${MATE}`, target: HARBOR, surface: 'mcp', limit: '500' });
  assert.deepEqual(ok.actor, { by: 'user', id: MATE });
  assert.equal(ok.target, HARBOR);
  assert.equal(ok.surface, 'mcp');
  assert.equal(ok.limit, 100, 'capped');
  assert.equal(parseViewsQuery({ format: 'csv' }).limit, 5000);
  assert.equal(parseViewsQuery({ actor: 'nobody' }).error, 'invalid_actor');
  assert.equal(parseViewsQuery({ actor: 'user:not-a-uuid' }).error, 'invalid_actor');
  assert.equal(parseViewsQuery({ surface: 'fax' }).error, 'invalid_surface');
  assert.equal(parseViewsQuery({ target: 'a),or(b' }).error, 'invalid_target');
  assert.equal(parseViewsQuery({ before: 'yesterday|x' }).error, 'invalid_before');
});

// ── Private records ──────────────────────────────────────────────────────────

test("a teammate's personal record reads as a private record: no name, no id", async () => {
  const out = await loadViews(db(), { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set([SECRET]) });
  const row = out.views.find((v) => v.id === '4');
  assert.deepEqual(row.target, { kind: 'person', id: null, name: null, private: true });
  assert.equal(targetLabel(row), 'a private record');
  assert.ok(!JSON.stringify(out).includes('Quiet Person'));
  assert.ok(!JSON.stringify(out).includes(SECRET));
});

test('a private record is never even looked up by name', async () => {
  const sb = db();
  await loadViews(sb, { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set([SECRET]) });
  const lookups = sb.calls.filter((q) => q.table === 'entity_list_rows').flatMap((q) => q.filters.filter((f) => f[0] === 'in').flatMap((f) => f[2]));
  assert.ok(!lookups.includes(SECRET));
});

test('filtering on a private record finds nothing, and never reads the log', async () => {
  const sb = db();
  const out = await loadViews(sb, { workspaceId: WS, viewerUserId: ADMIN, target: SECRET, hiddenIds: new Set([SECRET]) });
  assert.deepEqual(out, { views: [], next_before: null });
  assert.ok(!sb.calls.some((q) => q.table === 'view_log'));
});

test("a teammate's only-me document is private to an admin; a shared one is named", async () => {
  const out = await loadViews(db(), { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set() });
  assert.equal(out.views.find((v) => v.id === '2').target.private, true);
  assert.equal(out.views.find((v) => v.id === '2').target.name, null);
  assert.equal(out.views.find((v) => v.id === '3').target.name, 'Pricing notes');
  assert.ok(!JSON.stringify(out).includes('My private draft'));
});

test('names: records, people, keys; a list says how many', async () => {
  const out = await loadViews(db(), { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set() });
  const harbor = out.views.find((v) => v.id === '5');
  assert.equal(harbor.target.name, 'Harborline');
  assert.equal(harbor.actor.name, 'Fern Teammate');
  const mcp = out.views.find((v) => v.id === '4');
  assert.equal(mcp.actor.key_name, 'Laptop agent');
  assert.equal(actorLabel(mcp.actor), 'Fern Teammate (Laptop agent)');
  const list = out.views.find((v) => v.id === '1');
  assert.equal(targetLabel(list), '42 projects records');
  assert.equal(actorLabel(list.actor), 'Laptop agent (workspace key)');
  assert.equal(actorLabel(out.views.find((v) => v.id === '3').actor), 'Agent for Ada Admin');
});

// ── Filters, paging, the missing table ───────────────────────────────────────

test('filters reach the query; the page after a cursor is keyset', async () => {
  const sb = db();
  await loadViews(sb, { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set(),
    actor: { by: 'key', id: KEY }, surface: 'mcp', target: HARBOR, before: { at: '2026-11-08T10:03:00Z', id: '3' }, limit: 2 });
  const q = sb.calls.find((c) => c.table === 'view_log');
  const has = (...f) => q.filters.some((x) => JSON.stringify(x) === JSON.stringify(f));
  assert.ok(has('eq', 'workspace_id', WS));
  assert.ok(has('eq', 'api_key_id', KEY));
  assert.ok(has('eq', 'surface', 'mcp'));
  assert.ok(has('eq', 'target_id', HARBOR));
  assert.ok(q.filters.some((f) => f[0] === 'or' && f[1].includes('id.lt."3"')));
  assert.equal(q.limit, 2);
});

test('a full page has a next cursor; a short one does not', async () => {
  const two = await loadViews(db(), { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set(), limit: 5 });
  assert.equal(two.next_before, '2026-11-08T10:01:00Z|1');
  const short = await loadViews(db(), { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set(), limit: 50 });
  assert.equal(short.next_before, null);
});

test('before the migration: an empty list, not an error', async () => {
  const sb = db({ view_log: { data: null, error: { code: '42P01', message: 'relation "public.view_log" does not exist' } } });
  assert.deepEqual(await loadViews(sb, { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set() }), { views: [], next_before: null });
});

test('any other read failure throws', async () => {
  const sb = db({ view_log: { data: null, error: { code: '57014', message: 'timeout' } } });
  await assert.rejects(loadViews(sb, { workspaceId: WS, viewerUserId: ADMIN, hiddenIds: new Set() }), /timeout/);
});

// ── CSV ──────────────────────────────────────────────────────────────────────

test('the CSV: one line per view, private stays private, quotes and formulas are safe', () => {
  const views = [
    { id: '1', at: '2026-11-08T10:00:00Z', surface: 'app', actor: { kind: 'person', name: 'Fern, Teammate' }, target: { kind: 'company', id: HARBOR, name: '=HYPERLINK("x")', private: false }, list_count: null },
    { id: '2', at: '2026-11-08T10:01:00Z', surface: 'mcp', actor: { kind: 'api_key', name: 'Fern', key_name: 'Laptop' }, target: { kind: 'person', id: null, name: null, private: true }, list_count: null },
  ];
  const csv = viewsCsv(views);
  const lines = csv.trim().split('\r\n');
  assert.equal(lines[0], 'When,Who,Kind,Opened,Record id,Source');
  assert.equal(lines.length, 3);
  assert.ok(lines[1].includes('"Fern, Teammate"'));
  assert.ok(lines[1].includes(`"'=HYPERLINK(""x"")"`));
  assert.ok(lines[2].includes('a private record'));
  assert.ok(lines[2].endsWith(',,MCP'));
});

// ── The gate: owners and admins only, in the API ─────────────────────────────

function run(handler, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200, headers: {},
      status(c) { this.statusCode = c; return this; },
      setHeader(k, v) { this.headers[k] = v; },
      json(b) { resolve({ status: this.statusCode, body: b }); },
      send(b) { resolve({ status: this.statusCode, body: b, headers: this.headers }); },
    };
    handler(req, res);
  });
}

test('a member gets 403, and the log is never read', async () => {
  const sb = db();
  const h = makeViewsHandler({ getClient: () => sb, hiddenIds: async () => new Set() });
  for (const role of ['member', 'viewer', undefined]) {
    const out = await run(h, { workspaceId: WS, workspaceRole: role, internalUserId: MATE, query: {} });
    assert.equal(out.status, 403, String(role));
    assert.equal(out.body.error, 'admin_only');
  }
  assert.equal(sb.calls.length, 0);
});

test('no workspace is a 400; a bad filter is a 400', async () => {
  const h = makeViewsHandler({ getClient: () => db(), hiddenIds: async () => new Set() });
  assert.equal((await run(h, { workspaceRole: 'owner', query: {} })).status, 400);
  assert.equal((await run(h, { workspaceId: WS, workspaceRole: 'owner', query: { surface: 'x' } })).status, 400);
});

test('an owner or admin reads the log, with the people and keys to filter by', async () => {
  const h = makeViewsHandler({ getClient: () => db(), hiddenIds: async () => new Set([SECRET]) });
  for (const role of ['owner', 'admin']) {
    const out = await run(h, { workspaceId: WS, workspaceRole: role, internalUserId: ADMIN, query: {} });
    assert.equal(out.status, 200);
    assert.equal(out.body.views.length, 5);
    assert.deepEqual(out.body.people.map((p) => p.name).sort(), ['Ada Admin', 'Fern Teammate']);
    assert.deepEqual(out.body.keys, [{ id: KEY, name: 'Laptop agent' }]);
  }
});

test('format=csv answers a CSV attachment', async () => {
  const h = makeViewsHandler({ getClient: () => db(), hiddenIds: async () => new Set([SECRET]) });
  const out = await run(h, { workspaceId: WS, workspaceRole: 'admin', internalUserId: ADMIN, query: { format: 'csv' } });
  assert.match(out.headers['Content-Type'], /text\/csv/);
  assert.match(out.headers['Content-Disposition'], /views\.csv/);
  assert.ok(out.body.includes('a private record'));
  assert.ok(!out.body.includes('Quiet Person'));
});
