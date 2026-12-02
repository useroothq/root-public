// The public API core: POST /v2/people/:id/enrich, and the collectWindow paging helper. GET and POST
// /v2/insights were retired in GET-1302 (Pulse holds what customers say).
//
// Both routes are exercised end to end through Express against an in-process fake PostgREST
// (globalThis.fetch answers the Supabase REST calls from in-memory tables), so the tests pin the
// real query-builder calls, not a restatement of them. Provider HTTP (Findymail) is faked on the
// same stub. No network, no database.
import { test, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';

process.env.SUPABASE_URL = 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
process.env.SELF_HOSTED = 'true';            // requireEnrichmentQuota passes through, as on self-host
process.env.ENCRYPTION_KEY = 'a'.repeat(64);
delete process.env.ENRICHMENT_BUILTIN_FALLBACK;

const { default: express } = await import('express');
const { peopleV2Router, enrichmentFieldsAdded, isRecentlyEnriched, normaliseEnrichProvider } = await import('../src/routes/v2/people.mjs');
const { collectWindow } = await import('../src/lib/collectWindow.mjs');
const { encrypt } = await import('../src/utils/encryption.js');

// ── fake PostgREST ───────────────────────────────────────────────────────────
let tables = {};
let providerCalls = [];
let findymailReply = null;

const unquote = (v) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);
function cmp(a, b) {
  const da = Date.parse(a), db = Date.parse(b);
  if (typeof a === 'string' && Number.isFinite(da) && Number.isFinite(db) && /\d{4}-\d{2}-\d{2}/.test(a)) return da - db;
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
    case 'cs': return Array.isArray(v) && raw.replace(/^\{|\}$/g, '').split(',').every((x) => v.includes(x));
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
async function fakeSupabase(url, init = {}) {
  const u = new URL(url);
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || {});
  const json = (body, status = 200, extra = {}) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...extra } });
  if (u.pathname.startsWith('/rest/v1/rpc/')) return json(null);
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
    const list = (Array.isArray(body) ? body : [body]).map((r) => ({ id: r.id ?? `gen-${++idN}`, ...r }));
    tables[table].push(...list);
    const ret = prefer.includes('return=representation') ? list : undefined;
    if (wantsObject) return json(list[0], 201);
    return json(ret ?? null, 201);
  }
  if (method === 'PATCH') {
    const hit = filterRows(tables[table], params);
    for (const r of hit) Object.assign(r, body);
    return json(prefer.includes('return=representation') ? (wantsObject ? hit[0] : hit) : null, 200);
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
  if (s.startsWith('https://app.findymail.com')) {
    providerCalls.push({ url: s, body: JSON.parse(init.body) });
    return new Response(JSON.stringify(findymailReply ?? {}), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  if (s.includes('127.0.0.1')) return realFetch(url, init);
  throw new Error(`unexpected network call in test: ${s}`);
};

// ── app under test ───────────────────────────────────────────────────────────
const WS = '11111111-1111-4111-8111-111111111111';
const PERSON = '22222222-2222-4222-8222-222222222222';
const COMPANY = '33333333-3333-4333-8333-333333333333';
const OTHER_CO = '44444444-4444-4444-8444-444444444444';
const MEMBER = '55555555-5555-4555-8555-555555555555';

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.workspaceId = WS;
  req.viewerScope = req.get('x-test-scope') || 'admin';
  req.memberUserId = req.viewerScope === 'member' ? MEMBER : null;
  next();
});
app.use('/v2/people', peopleV2Router);
const server = await new Promise((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => { server.closeAllConnections?.(); server.close(); });
const call = async (method, path, body, headers = {}) => {
  const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
};

const findymailKeyRow = () => ({ workspace_id: WS, provider_id: 'prov-findymail', is_verified: true, created_at: '2026-01-01T00:00:00Z', encrypted_credentials: { api_key: encrypt('fm_test_key') } });

beforeEach(() => {
  providerCalls = [];
  findymailReply = null;
  tables = {
    workspaces: [{ id: WS, team_id: 'team-1', business_type: null, open_account_visibility: null }],
    entities: [
      { id: PERSON, workspace_id: WS, type: 'person', status: 'active' },
      { id: COMPANY, workspace_id: WS, type: 'company', status: 'active' },
      { id: OTHER_CO, workspace_id: WS, type: 'company', status: 'active' },
    ],
    contacts: [{
      id: PERSON, workspace_id: WS, email: 'sarah@acme.com', linkedin_url: null, first_name: 'Sarah', last_name: 'Lee',
      company: null, domain: 'acme.com', job_title: null, enrichment_status: null, enrichment_source: null, enriched_at: null,
    }],
    workflow_providers: [{ id: 'prov-findymail', name: 'findymail' }, { id: 'prov-apollo', name: 'apollo' }, { id: 'prov-prospeo', name: 'prospeo' }],
    workflow_provider_connections: [],
    observations: [],
    claims: [],
    entity_identifiers: [],
    relationships: [],
    insight_tags: [],
    insight_items: [],
  };
});

// ── POST /v2/people/:id/enrich ───────────────────────────────────────────────

test('enrich: pure helpers', () => {
  assert.deepEqual(enrichmentFieldsAdded({ email: 'a@b.co', job_title: '', domain: null }, { email: 'a@b.co', job_title: 'CTO', domain: 'b.co', enrichment_status: 'complete' }), ['job_title', 'domain']);
  assert.equal(isRecentlyEnriched(new Date(Date.now() - 5 * 86400000).toISOString()), true);
  assert.equal(isRecentlyEnriched(new Date(Date.now() - 120 * 86400000).toISOString()), false);
  assert.equal(isRecentlyEnriched(null), false);
  assert.equal(normaliseEnrichProvider('Apollo'), 'apollo');
  assert.equal(normaliseEnrichProvider('hubspot'), null);
});

test('enrich: a non-UUID id is 400 invalid_id', async () => {
  const r = await call('POST', '/v2/people/sarah@acme.com/enrich', {});
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'invalid_id');
});

test('enrich: unknown id, or a company id, is 404 person_not_found', async () => {
  const a = await call('POST', `/v2/people/99999999-9999-4999-8999-999999999999/enrich`, {});
  assert.equal(a.status, 404);
  assert.equal(a.body.error, 'person_not_found');
  const b = await call('POST', `/v2/people/${COMPANY}/enrich`, {});
  assert.equal(b.status, 404);
  assert.equal(b.body.error, 'person_not_found');
});

test('enrich: a member key on a closed workspace cannot reach someone outside its book (404)', async () => {
  tables.workspaces[0].open_account_visibility = false;
  const r = await call('POST', `/v2/people/${PERSON}/enrich`, {}, { 'x-test-scope': 'member' });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'person_not_found');
});

test('enrich: no provider key connected is 409 no_enrichment_provider', async () => {
  const r = await call('POST', `/v2/people/${PERSON}/enrich`, {});
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'no_enrichment_provider');
  assert.equal(providerCalls.length, 0);
});

test('enrich: a recent enrichment is reused without calling a provider, unless force', async () => {
  tables.workflow_provider_connections.push(findymailKeyRow());
  tables.observations.push({ id: 'o1', workspace_id: WS, entity_id: PERSON, method: 'enrichment', source: 'findymail', observed_at: new Date(Date.now() - 3 * 86400000).toISOString() });
  const r = await call('POST', `/v2/people/${PERSON}/enrich`, {});
  assert.equal(r.status, 200);
  assert.equal(r.body.enriched, false);
  assert.equal(r.body.cached, true);
  assert.equal(r.body.provider, null);
  assert.deepEqual(r.body.fields_added, []);
  assert.equal(r.body.person.id, PERSON);
  assert.equal(r.body.last_provider, 'findymail');
  assert.equal(providerCalls.length, 0, 'nothing spent inside the reuse window');

  findymailReply = { contact: { email: 'sarah@acme.com', linkedin_url: 'https://www.linkedin.com/in/sarahlee' } };
  const f = await call('POST', `/v2/people/${PERSON}/enrich`, { force: true });
  assert.equal(f.status, 200);
  assert.equal(f.body.cached, false);
  assert.equal(providerCalls.length, 1, 'force re-runs the waterfall');
});

test('enrich: runs the waterfall once and reports provider + fields added', async () => {
  tables.workflow_provider_connections.push(findymailKeyRow());
  findymailReply = { contact: { email: 'sarah@acme.com', linkedin_url: 'https://www.linkedin.com/in/sarahlee', company: 'Acme Inc' } };
  const r = await call('POST', `/v2/people/${PERSON}/enrich`, {});
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(providerCalls.length, 1);
  assert.match(providerCalls[0].url, /findymail\.com\/api\/search\/name/);
  assert.deepEqual(providerCalls[0].body, { name: 'Sarah Lee', domain: 'acme.com' });
  assert.equal(r.body.enriched, true);
  assert.equal(r.body.provider, 'findymail');
  assert.deepEqual(r.body.fields_added, ['linkedin_url']);
  assert.equal(r.body.person.linkedin_url, 'https://www.linkedin.com/in/sarahlee');
  // The provider's attributes land as enrichment observations with the true source.
  assert.ok(tables.observations.some((o) => o.method === 'enrichment' && o.source === 'findymail' && o.property === 'company'));
  assert.equal(r.body.person.enrichment_source, 'findymail');
  // The enrichment allowance counts this row; billable as its own unit, not an op.
  const log = tables.workspace_system_log.filter((l) => l.event_type === 'enrichment_run' && l.metadata?.from === 'v2_people');
  assert.equal(log.length, 1);
  assert.equal(log[0].billable_ops, 0);
});

test('enrich: a person with no usable identifier is 422, before any provider call', async () => {
  tables.workflow_provider_connections.push(findymailKeyRow());
  Object.assign(tables.contacts[0], { email: null, linkedin_url: null, domain: null });
  const r = await call('POST', `/v2/people/${PERSON}/enrich`, {});
  assert.equal(r.status, 422);
  assert.equal(r.body.error, 'no_usable_identifier');
  assert.equal(providerCalls.length, 0);
});

// ── collectWindow (the window helper, moved out of the retired /v2/insights, GET-1302) ──

test('collectWindow pages past rows the filter drops', async () => {
  const src = Array.from({ length: 23 }, (_, i) => ({ n: i }));
  const fetchPage = async (from, to) => src.slice(from, to + 1);
  const keep = (r) => r.n % 2 === 0;                     // 12 kept: 0,2,…,22
  const w = await collectWindow(fetchPage, keep, { offset: 3, limit: 4, pageSize: 5 });
  assert.deepEqual(w.rows.map((r) => r.n), [6, 8, 10, 12]);
  assert.equal(w.has_more, true);
  const end = await collectWindow(fetchPage, keep, { offset: 10, limit: 4, pageSize: 5 });
  assert.deepEqual(end.rows.map((r) => r.n), [20, 22]);
  assert.equal(end.has_more, false);
});
