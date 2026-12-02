// The OpenAPI spec (apps/api/openapi/v2.yaml) against the routes the API really serves (GET-1647).
//
// Loads the spec and the real Express app (src/index.mjs exports it and does not listen when
// imported), walks the app's router stack the way Express dispatches, and fails when:
//   1. a documented method + path has no route, or a request to it would land on a different route
//      first (e.g. `/:id` declared before `/outlook` swallows it);
//   2. a documented path sits under a /v2 mount that is not public (Cloud mounts its own /v2 routes
//      from src/cloud; the public spec must never describe one);
//   3. a public /v2 mount is neither documented nor in UNDOCUMENTED below, or an UNDOCUMENTED entry
//      is no longer mounted. A new public route family therefore needs a decision: document it in
//      the spec, or list it here with a reason.
// Undocumented routes under a documented mount are printed as diagnostics, not failures.
//
// Then it calls every documented operation through the real app (every middleware, a real API key)
// over the in-process fake database (fakeRestTables.mjs, seeded with v2World.mjs), and fails when:
//   4. a documented query parameter is refused as `unknown_query_param`, or a list route accepts a
//      parameter the spec does not document (its 400 names what it supports);
//   5. a 200 answer does not validate against the documented response schema (a small JSON Schema
//      check below: type, required, properties, items, enum, const, $ref, oneOf/anyOf/allOf).
//
// Run: cd apps/api && node --test tests/openapiDrift.test.mjs   (needs packages/core built)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

Object.assign(process.env, {
  SELF_HOSTED: 'true',
  NODE_ENV: 'test',
  // The fake database (fakeRestTables.mjs answers every call to this origin in-process).
  SUPABASE_URL: 'http://fake-supabase.test',
  SUPABASE_SERVICE_ROLE_KEY: 'dummy-service-role-key',
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY ?? 'dummy-anon-key',
  SUPABASE_JWT_SECRET: process.env.SUPABASE_JWT_SECRET ?? 'dummy-jwt-secret-at-least-32-characters-long',
  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? 'dummy',
  OPENAI_API_KEY: process.env.OPENAI_API_KEY ?? 'dummy',
  SKIP_CATALOGUE_SYNC: '1',
});

const SPEC_PATH = fileURLToPath(new URL('../openapi/v2.yaml', import.meta.url));
const INDEX_PATH = fileURLToPath(new URL('../src/index.mjs', import.meta.url));

// Public /v2 mounts the spec does not cover yet, and why. Documenting one means adding its paths to
// the spec and deleting its line here.
export const UNDOCUMENTED = {
  '/v2/drafts': 'email drafting for the plugin',
  '/v2/score': 'ICP scoring writes',
  '/v2/scores': 'bring-your-own-scorer writes',
  '/v2/intelligence': 'the Intelligence files, read by the MCP',
  '/v2/campaigns': 'campaign reporting',
  '/v2/pipeline': 'pipeline reporting',
  '/v2/pipelines': 'CRM pipelines',
  '/v2/audit': 'CRM audit',
  '/v2/verify': 're-derive one fact',
  '/v2/dedup': 'dedup for the web app',
  '/v2/workspace/facts': 'workspace facts',
  '/v2/foundations': 'onboarding foundations',
  '/v2/rules': 'rules',
  '/v2/decisions': 'the decision loop',
  '/v2/lead-lists': 'lead lists (web app)',
  '/v2/notes': 'notes',
  '/v2/documents': 'documents',
  '/v2/wiki': 'the wiki',
  '/v2/company-documents': 'old name of /v2/wiki',
  '/v2/desk': 'the desk and skills',
  '/v2/fields': 'the data model',
  '/v2/assignments': 'skill assignments',
  '/v2/changes': 'skill change history',
  '/v2/signals': 'website signals',
  '/v2/leads': 'leads (web app)',
  '/v2/unresolved': 'identity review',
  '/v2/crm-agent': 'deal attribution answers',
  '/v2/members': 'workspace members',
  '/v2/icp': 'ICP definition and scorer',
  '/v2/usage': 'usage',
  '/v2/workflows': 'workflows',
  '/v2/rev-plays': 'plays',
  '/v2/approvals': 'play approvals',
  '/v2/webhooks': 'webhooks',
  '/v2/events': 'the event list',
  '/v2/dashboards': 'dashboards',
  '/v2/backfill/own': 'the CLI backfill',
  '/v2/runner': 'the CLI runner',
};

const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

// `/x/{id}` and `/x/:id` and `/x/:decision(accept|dismiss)` all read as `/x/:`.
const norm = (p) => p.replace(/\{[^}]+\}/g, ':').replace(/:[A-Za-z0-9_]+(\([^)]*\))?\??/g, ':').replace(/\/+$/, '') || '/';
const sample = (p) => p.replace(/\{[^}]+\}/g, 'sample-id');

// Express 4 keeps a mount's path only as a regexp: /^\/v2\/accounts\/?(?=\/|$)/i -> /v2/accounts.
function mountPath(layer) {
  if (layer.regexp?.fast_slash) return '';
  const src = layer.regexp?.source ?? '';
  const m = src.match(/^\^((?:\\\/[^\\?()[\]]+)*)\\\/\?\(\?=\\\/\|\$\)$/);
  return m ? m[1].replace(/\\\//g, '/').replace(/\\(.)/g, '$1') : null;
}

/** Every route the app serves: { method, path (normalised), mount, cloud }. */
function collectRoutes(stack, prefix = '', mount = null, out = []) {
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) {
        if (layer.route.methods[method] && METHODS.includes(method)) {
          out.push({ method, path: norm(prefix + layer.route.path), mount });
        }
      }
    } else if (layer.handle?.stack) {
      const p = mountPath(layer);
      if (p == null) continue;
      collectRoutes(layer.handle.stack, prefix + p, mount ?? (prefix + p), out);
    }
  }
  return out;
}

/** The route Express would pick first for METHOD URL, as its normalised template (null when none). */
function dispatch(stack, method, url, prefix = '') {
  for (const layer of stack) {
    if (layer.route) {
      if (!layer.route.methods[method] && !layer.route.methods._all) continue;
      if (layer.match(url)) return norm(prefix + layer.route.path);
    } else if (layer.handle?.stack) {
      if (!layer.match(url)) continue;
      const p = layer.path ?? '';
      const rest = url.slice(p.length) || '/';
      const hit = dispatch(layer.handle.stack, method, rest.startsWith('/') ? rest : `/${rest}`, prefix + p);
      if (hit) return hit;
    }
  }
  return null;
}

// The /v2 prefixes index.mjs mounts itself. Anything else under /v2 in the app came from cloud/.
function publicMounts() {
  const src = readFileSync(INDEX_PATH, 'utf8');
  return new Set([...src.matchAll(/app\.use\(\s*'(\/v2\/[^']+)'/g)].map((m) => m[1]));
}

const spec = parse(readFileSync(SPEC_PATH, 'utf8'));
const { db } = await import('./fakeRestTables.mjs');
const world = await import('./v2World.mjs');
const { app } = await import('../src/index.mjs');
const appStack = app._router.stack;
const routes = collectRoutes(appStack).filter((r) => r.mount?.startsWith('/v2'));
const PUBLIC = publicMounts();

const documented = [];
for (const [path, item] of Object.entries(spec.paths ?? {})) {
  for (const method of METHODS) if (item[method]) documented.push({ method, path, op: item[method].operationId });
}
// The longest public mount a path sits under.
const mountOf = (path) => [...PUBLIC].filter((m) => path === m || path.startsWith(`${m}/`)).sort((a, b) => b.length - a.length)[0] ?? null;

test('the spec is OpenAPI 3.1 with bearer auth, and every operation has a unique operationId', () => {
  assert.match(spec.openapi, /^3\.1\./);
  assert.equal(spec.components?.securitySchemes?.bearerAuth?.scheme, 'bearer');
  const ids = documented.map((d) => d.op);
  assert.ok(ids.every(Boolean), 'an operation has no operationId');
  assert.equal(new Set(ids).size, ids.length, 'duplicate operationId');
  assert.ok(documented.length >= 20, `expected the everyday routes, found ${documented.length}`);
});

test('the app was walked (sanity: the walker finds the routes it must)', () => {
  assert.ok(routes.length > 100, `only ${routes.length} /v2 routes found; the stack walker is broken`);
  assert.ok(routes.some((r) => r.method === 'post' && r.path === '/v2/observations'));
});

test('every documented operation exists, and a request to it reaches that route first', () => {
  const problems = [];
  for (const d of documented) {
    const want = norm(d.path);
    if (!routes.some((r) => r.method === d.method && r.path === want)) {
      problems.push(`${d.method.toUpperCase()} ${d.path} (${d.op}): no such route in the app`);
      continue;
    }
    const got = dispatch(appStack, d.method, sample(d.path));
    if (got !== want) problems.push(`${d.method.toUpperCase()} ${d.path} (${d.op}): a request lands on ${got ?? 'nothing'} instead`);
  }
  assert.deepEqual(problems, []);
});

test('the spec documents public routes only (none of Cloud\'s)', () => {
  const problems = documented.filter((d) => !mountOf(d.path)).map((d) => `${d.method.toUpperCase()} ${d.path} is not under a public /v2 mount`);
  assert.deepEqual(problems, []);
});

test('every public /v2 mount is documented or listed in UNDOCUMENTED, and the list has no stale entry', (t) => {
  const covered = new Set(documented.map((d) => mountOf(d.path)));
  const missing = [...PUBLIC].filter((m) => !covered.has(m) && !(m in UNDOCUMENTED));
  assert.deepEqual(missing, [], 'document these in apps/api/openapi/v2.yaml, or add them to UNDOCUMENTED with a reason');
  const stale = Object.keys(UNDOCUMENTED).filter((m) => !PUBLIC.has(m) || covered.has(m));
  assert.deepEqual(stale, [], 'these UNDOCUMENTED entries are no longer mounted, or are now documented: remove them');

  // Undocumented routes under a documented mount: not a failure, but visible.
  const known = new Set(documented.map((d) => `${d.method} ${norm(d.path)}`));
  const gaps = routes
    .filter((r) => covered.has(mountOf(r.path)) && PUBLIC.has(r.mount) && !known.has(`${r.method} ${r.path}`))
    .map((r) => `${r.method.toUpperCase()} ${r.path}`);
  for (const g of [...new Set(gaps)].sort()) t.diagnostic(`undocumented: ${g}`);
});

// ── Requests and responses, through the real app ────────────────────────────────────────────────

const resolve = (node) => {
  let n = node;
  while (n && n.$ref) n = n.$ref.replace(/^#\//, '').split('/').reduce((o, k) => o[k], spec);
  return n;
};

/** Errors of `value` against `schema` (the subset of JSON Schema the spec uses), as path: message. */
export function validate(schema, value, path = '$') {
  const s = resolve(schema);
  if (!s || s === true || Object.keys(s).length === 0) return [];
  const errs = [];
  if (s.allOf) for (const sub of s.allOf) errs.push(...validate(sub, value, path));
  if (s.anyOf && !s.anyOf.some((sub) => validate(sub, value, path).length === 0)) errs.push(`${path}: matches none of anyOf`);
  if (s.oneOf) {
    const n = s.oneOf.filter((sub) => validate(sub, value, path).length === 0).length;
    if (n !== 1) errs.push(`${path}: matches ${n} of oneOf (exactly one required)`);
  }
  if ('const' in s && value !== s.const) errs.push(`${path}: expected ${JSON.stringify(s.const)}`);
  if (s.enum && !s.enum.includes(value)) errs.push(`${path}: ${JSON.stringify(value)} is not one of ${s.enum.join(', ')}`);
  if (s.type) {
    const types = [].concat(s.type);
    const t = value === null ? 'null' : Array.isArray(value) ? 'array' : Number.isInteger(value) ? 'integer' : typeof value;
    const ok = types.includes(t) || (t === 'integer' && types.includes('number'));
    if (!ok) return [...errs, `${path}: expected ${types.join('|')}, got ${t}`];
  }
  if (typeof value === 'number') {
    if (s.minimum != null && value < s.minimum) errs.push(`${path}: below minimum ${s.minimum}`);
    if (s.maximum != null && value > s.maximum) errs.push(`${path}: above maximum ${s.maximum}`);
  }
  if (Array.isArray(value) && s.items) value.forEach((v, i) => errs.push(...validate(s.items, v, `${path}[${i}]`)));
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const k of s.required ?? []) if (!(k in value)) errs.push(`${path}: missing required ${k}`);
    for (const [k, v] of Object.entries(value)) {
      if (s.properties?.[k]) errs.push(...validate(s.properties[k], v, `${path}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${path}: unexpected property ${k}`);
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') errs.push(...validate(s.additionalProperties, v, `${path}.${k}`));
    }
  }
  return errs;
}

/** A value for a query parameter that its schema allows, as a string. */
function sampleParam(p) {
  const s = resolve(p.schema) ?? {};
  if (s.enum) return String(s.enum[0]);
  if (s.type === 'boolean') return 'true';
  if (s.type === 'integer' || s.type === 'number') return String(s.minimum ?? 1);
  if (s.pattern === '^\\d+[dhm]$') return '30d';
  if (s.pattern === '^source://') return 'source://gmail/sample-thread';
  if (s.format === 'uuid') return world.ACCOUNTS[0];
  if (['since', 'until'].includes(p.name)) return '2026-01-01';
  return 'harborline';
}

const BODIES = {
  context: { focus: 'harborline.example', intent: 'call_prep' },
  query: { scope: { kind: 'event', since_days: 30 } },
  record: { focus: 'harborline.example', observations: [{ kind: 'event', property: 'interaction.call', value: { summary: 'Intro call' }, source: 'drift-test', external_id: 'drift-1' }] },
  sql: { query: 'select entity_id, name from accounts', limit: 5 },
};
const PATH_IDS = { '/v2/people/{id}': world.PERSON, '/v2/deals/{id}': world.DEAL };

let server; let base;
async function call(method, url, body, key = world.KEYS.admin) {
  if (!server) {
    const { createServer } = await import('node:http');
    server = createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${server.address().port}`;
  }
  const res = await fetch(base + url, {
    method: method.toUpperCase(),
    headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, json, text };
}

const ops = documented.map((d) => {
  const item = spec.paths[d.path][d.method];
  const params = [...(spec.paths[d.path].parameters ?? []), ...(item.parameters ?? [])].map(resolve);
  const url = d.path.replace(/\{[^}]+\}/g, () => encodeURIComponent(PATH_IDS[d.path] ?? world.ACCOUNTS[0]));
  return { ...d, item, params, url };
});
const qs = (pairs) => (pairs.length ? `?${new URLSearchParams(pairs)}` : '');

test('every documented query parameter is accepted, and every list route documents all it accepts', async (t) => {
  world.seedV2World(db);
  const problems = [];
  for (const o of ops.filter((x) => x.method === 'get')) {
    const query = o.params.filter((p) => p.in === 'query');
    const required = query.filter((p) => p.required).map((p) => [p.name, sampleParam(p)]);
    for (const p of query) {
      const r = await call('get', o.url + qs([...required.filter(([n]) => n !== p.name), [p.name, sampleParam(p)]]));
      if (r.status === 400 && r.json?.error === 'unknown_query_param') problems.push(`${o.op}: documented ?${p.name} is refused: ${r.json.detail}`);
    }
    const probe = await call('get', o.url + qs([...required, ['zz_not_a_param', '1']]));
    if (probe.status === 400 && Array.isArray(probe.json?.supported)) {
      const known = new Set(query.map((p) => p.name));
      const extra = probe.json.supported.filter((n) => !known.has(n));
      if (extra.length) problems.push(`${o.op}: accepts ${extra.map((n) => `?${n}`).join(', ')}, which the spec does not document`);
    } else {
      t.diagnostic(`${o.op}: does not reject an unknown query parameter (${probe.status})`);
    }
  }
  assert.deepEqual(problems, []);
});

test('a 200 answer from each documented operation matches its documented schema', async (t) => {
  world.seedV2World(db);
  const problems = [];
  let checked = 0;
  for (const o of ops) {
    const query = o.params.filter((p) => p.in === 'query');
    const pairs = query.filter((p) => p.required || p.name === 'include').map((p) => [p.name, sampleParam(p)]);
    const r = await call(o.method, o.url + qs(pairs), o.method === 'post' ? BODIES[o.op] : undefined);
    const schema = o.item.responses?.['200']?.content?.['application/json']?.schema;
    if (r.status !== 200) {
      t.diagnostic(`${o.op}: ${r.status} ${r.text.slice(0, 120)} (shape not checked)`);
      if (r.status >= 500) problems.push(`${o.op}: ${r.status} on the seeded world`);
      continue;
    }
    if (!r.json) { problems.push(`${o.op}: 200 but not JSON`); continue; }
    checked++;
    for (const e of validate(schema, r.json)) problems.push(`${o.op}: ${e}`);
  }
  assert.deepEqual(problems, []);
  assert.ok(checked >= 18, `only ${checked} operations answered 200 on the seeded world; seed more`);
});

test('an ambiguous name validates against getAccount and accountOutlook (oneOf branches must not overlap)', () => {
  const ambiguous = { status: 'ambiguous', candidates: [{ entity_id: world.ACCOUNTS[0], name: 'Harborline' }, { entity_id: world.ACCOUNTS[1], name: 'Harborline Labs' }] };
  const problems = [];
  for (const op of ['getAccount', 'accountOutlook']) {
    const o = ops.find((x) => x.op === op);
    for (const e of validate(o.item.responses['200'].content['application/json'].schema, ambiguous)) problems.push(`${op}: ${e}`);
  }
  assert.deepEqual(problems, []);
});

test('documented error answers match their schemas (refused SQL, a read-only key writing, no key, a bad filter)', async () => {
  world.seedV2World(db);
  const schemaOf = (op, status) => {
    const o = ops.find((x) => x.op === op);
    return resolve(o.item.responses[status]).content['application/json'].schema;
  };
  const cases = [
    ['sql', '400', await call('post', '/v2/sql', { query: 'delete from accounts' }), 'sql_rejected'],
    ['sql', '400', await call('post', '/v2/sql', { query: 'select 1', limit: 0 }), 'invalid_limit'],
    ['sql', '408', await call('post', '/v2/sql', { query: 'select * from accounts a cross join accounts b where a.name = \'slow_view\'' }), 'sql_timeout'],
    ['record', '403', await call('post', '/v2/observations', BODIES.record, world.KEYS.readonly), 'read_only_key'],
    ['whoami', '401', await call('get', '/v2/workspace/whoami', undefined, null), 'api_key_required'],
    ['whoami', '401', await call('get', '/v2/workspace/whoami', undefined, world.KEYS.revoked), 'invalid_api_key'],
    ['whoami', '401', await call('get', '/v2/workspace/whoami', undefined, world.KEYS.expired), 'api_key_expired'],
    ['listAccounts', '400', await call('get', '/v2/accounts?colour=blue'), 'unknown_query_param'],
  ];
  const problems = [];
  for (const [op, status, r, code] of cases) {
    if (String(r.status) !== status || r.json?.error !== code) { problems.push(`${op}: expected ${status} ${code}, got ${r.status} ${r.text.slice(0, 120)}`); continue; }
    for (const e of validate(schemaOf(op, status), r.json)) problems.push(`${op} ${status}: ${e}`);
  }
  // A read-only key may run SQL: it never writes.
  const ro = await call('post', '/v2/sql', BODIES.sql, world.KEYS.readonly);
  if (ro.status !== 200) problems.push(`sql with a read-only key: ${ro.status} ${ro.text.slice(0, 120)}`);
  if (server) await new Promise((r) => { server.closeAllConnections?.(); server.close(r); });
  assert.deepEqual(problems, []);
});
