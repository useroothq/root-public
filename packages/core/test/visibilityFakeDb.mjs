// A small in-memory Supabase for the visibility tests (2026-11-17): enough of the query builder for
// the memory readers (topics.mjs) and the privacy helpers. Not a test file itself.

const get = (row, col) => {
  // value->metadata->>source_ref style paths
  const parts = String(col).split(/->>?/);
  let v = row;
  for (const p of parts) v = v == null ? undefined : v[p];
  return v;
};

export function fakeDb(tables = {}, { rpc = {} } = {}) {
  const writes = [];
  const from = (table) => {
    const rows = () => tables[table] ?? (tables[table] = []);
    const filters = [];
    let lo = 0, hi = Infinity, ord = null, update = null, insert = null;
    const b = {
      select() { return b; },
      eq(c, v) { filters.push(r => get(r, c) === v); return b; },
      filter(c, op, v) { if (op === 'eq') filters.push(r => get(r, c) === v); return b; },
      neq(c, v) { filters.push(r => get(r, c) !== v); return b; },
      in(c, vs) { filters.push(r => vs.includes(get(r, c))); return b; },
      is(c, v) { filters.push(r => (get(r, c) ?? null) === v); return b; },
      not(c, op, v) { if (op === 'is') filters.push(r => (get(r, c) ?? null) !== v); else filters.push(r => get(r, c) !== v); return b; },
      like(c, p) { const re = new RegExp('^' + p.replace(/[.]/g, '\\.').replace(/%/g, '.*') + '$'); filters.push(r => re.test(String(get(r, c)))); return b; },
      ilike(c, p) { const re = new RegExp('^' + p.replace(/[.]/g, '\\.').replace(/%/g, '.*') + '$', 'i'); filters.push(r => re.test(String(get(r, c)))); return b; },
      gte(c, v) { filters.push(r => String(get(r, c)) >= String(v)); return b; },
      lt(c, v) { filters.push(r => String(get(r, c)) < String(v)); return b; },
      lte(c, v) { filters.push(r => String(get(r, c)) <= String(v)); return b; },
      overlaps(c, vs) { filters.push(r => (get(r, c) ?? []).some(x => vs.includes(x))); return b; },
      or() { return b; },
      order(c, o) { ord = { c, asc: o?.ascending !== false }; return b; },
      limit(n) { hi = Math.min(hi, lo + n - 1); return b; },
      range(a, z) { lo = a; hi = z; return b; },
      maybeSingle() { return b.then(r => ({ data: r.data?.[0] ?? null, error: null })); },
      single() { return b.then(r => ({ data: r.data?.[0] ?? null, error: null })); },
      update(patch) { update = patch; return b; },
      insert(r) { insert = r; return b; },
      upsert(r) { insert = r; return b; },
      then(res, rej) {
        let out = rows().filter(r => filters.every(f => f(r)));
        if (update) { for (const r of out) Object.assign(r, update); writes.push({ table, update, n: out.length }); }
        if (insert) { const list = Array.isArray(insert) ? insert : [insert]; rows().push(...list); writes.push({ table, insert: list }); out = list; }
        if (ord) out = out.slice().sort((x, y) => String(get(x, ord.c) ?? '').localeCompare(String(get(y, ord.c) ?? '')) * (ord.asc ? 1 : -1));
        return Promise.resolve({ data: out.slice(lo, hi + 1), error: null }).then(res, rej);
      },
    };
    return b;
  };
  return {
    writes, tables, from,
    rpc(fn, args) {
      if (!rpc[fn]) return Promise.resolve({ data: null, error: { code: 'PGRST202', message: `function ${fn} not found` } });
      return Promise.resolve({ data: rpc[fn](args), error: null });
    },
  };
}
