// An in-process fake PostgREST: answers the Supabase REST calls from in-memory tables, so a test can
// run real Express routers with their real query-builder calls. No network, no database.
let idN = 0;
export const db = { tables: {}, rpc: {} };

const unquote = (v) => (v.startsWith('"') && v.endsWith('"') ? v.slice(1, -1) : v);
function cmp(a, b) {
  const da = Date.parse(a), db = Date.parse(b);
  if (typeof a === 'string' && Number.isFinite(da) && Number.isFinite(db) && /\d{4}-\d{2}-\d{2}/.test(a)) return da - db;
  if (typeof a === 'number' && b !== '' && Number.isFinite(Number(b))) return a - Number(b);
  return a < b ? -1 : a > b ? 1 : 0;
}
const likeRe = (pat, flags) => new RegExp(`^${pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/[%*]/g, '.*')}$`, flags);
function test1(row, col, expr) {
  if (expr.startsWith('not.')) return !test1(row, col, expr.slice(4));
  const dot = expr.indexOf('.');
  const op = expr.slice(0, dot);
  const raw = unquote(expr.slice(dot + 1));
  // A JSON path (`value->>content`): the text at that key.
  const v = col.includes('->>') ? (() => { const [c, k] = col.split('->>'); const x = row[c]?.[k]; return x == null ? null : String(x); })() : row[col];
  switch (op) {
    case 'eq': return v != null && String(v) === raw;
    case 'neq': return String(v) !== raw;
    case 'is': return raw === 'null' ? v == null : String(v) === raw;
    case 'in': return raw.replace(/^\(|\)$/g, '').split(',').map(unquote).includes(String(v));
    case 'gte': return v != null && cmp(v, raw) >= 0;
    case 'gt': return v != null && cmp(v, raw) > 0;
    case 'lte': return v != null && cmp(v, raw) <= 0;
    case 'lt': return v != null && cmp(v, raw) < 0;
    case 'like': return v != null && likeRe(raw, '').test(String(v));
    case 'ilike': return v != null && likeRe(raw, 'i').test(String(v));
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
function partMatch(row, part) {
  if (part.startsWith('and(')) return splitTop(part.slice(4, -1)).every((p) => partMatch(row, p));
  const i = part.indexOf('.');
  return test1(row, part.slice(0, i), part.slice(i + 1));
}
const orMatch = (row, expr) => splitTop(expr.replace(/^\(|\)$/g, '')).some((p) => partMatch(row, p));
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
async function fakeSupabase(url, init = {}) {
  const u = new URL(url);
  const method = (init.method || 'GET').toUpperCase();
  const headers = new Headers(init.headers || {});
  const json = (body, status = 200, extra = {}) => new Response(body === undefined ? '' : JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...extra } });
  if (u.pathname.startsWith('/rest/v1/rpc/')) {
    const fn = db.rpc[u.pathname.replace('/rest/v1/rpc/', '')];
    return json(fn ? fn(init.body ? JSON.parse(init.body) : {}) : null);
  }
  if (process.env.FAKE_LOG) console.log('REST', method, u.pathname.replace('/rest/v1/', ''), u.search.slice(0, 150));
  const table = u.pathname.replace('/rest/v1/', '');
  if (db.fail === table) return json(db.failWith ?? { message: 'canceling statement due to statement timeout', code: '57014' }, 500);
  db.tables[table] ??= [];
  const params = [...u.searchParams.entries()];
  const wantsObject = (headers.get('accept') || '').includes('vnd.pgrst.object');
  const prefer = headers.get('prefer') || '';
  if (method === 'GET' || method === 'HEAD') {
    let rows = orderRows(filterRows(db.tables[table], params), u.searchParams.get('order'));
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
    db.tables[table].push(...list);
    if (wantsObject) return json(list[0], 201);
    return json(prefer.includes('return=representation') ? list : null, 201);
  }
  if (method === 'PATCH') {
    const hit = filterRows(db.tables[table], params);
    for (const r of hit) Object.assign(r, body);
    return json(prefer.includes('return=representation') ? (wantsObject ? hit[0] : hit) : null, 200);
  }
  if (method === 'DELETE') {
    const hit = new Set(filterRows(db.tables[table], params));
    db.tables[table] = db.tables[table].filter((r) => !hit.has(r));
    return json(prefer.includes('return=representation') ? [...hit] : null, 200);
  }
  return json(null);
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const s = String(url);
  if (s.startsWith('http://fake-supabase.test')) return fakeSupabase(s, init);
  if (s.includes('api.openai.com/v1/embeddings')) return new Response(JSON.stringify({ data: [{ index: 0, embedding: [0.1, 0.2] }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  if (s.includes('127.0.0.1')) return realFetch(url, init);
  throw new Error(`unexpected network call in test: ${s}`);
};
