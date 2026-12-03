// A small in-memory database: enough of PostgREST's chain for the GTM Brain's reads and writes (GET-1400).
export function memDb(seed = {}) {
  const tables = Object.fromEntries(Object.entries(seed).map(([k, v]) => [k, v.map(r => ({ ...r }))]));
  let n = 0;
  const rowsOf = (t) => (tables[t] ??= []);
  // A JSON path (`value->metadata->>source_ref`) walks every step.
  const get = (row, key) => key.split(/->>?/).reduce((v, k) => (v == null ? v : v[k]), row);
  return {
    tables,
    from(table) {
      const filters = [];
      let op = 'select', payload = null, limit = Infinity, order = null, conflict = ['id'];
      const q = {
        select: () => q,
        insert: (r) => { op = 'insert'; payload = r; return q; },
        upsert: (r, o = {}) => { op = 'upsert'; payload = r; conflict = String(o.onConflict ?? 'id').split(',').map(x => x.trim()).filter(Boolean); return q; },
        update: (r) => { op = 'update'; payload = r; return q; },
        delete: () => { op = 'delete'; return q; },
        eq: (k, v) => { filters.push(r => String(get(r, k)) === String(v)); return q; },
        neq: (k, v) => { filters.push(r => String(get(r, k)) !== String(v)); return q; },
        is: (k, v) => { filters.push(r => (get(r, k) ?? null) === v); return q; },
        not: (k, o, v) => { filters.push(r => !(o === 'is' ? (get(r, k) ?? null) === v : String(get(r, k)) === String(v))); return q; },
        in: (k, vs) => { filters.push(r => vs.map(String).includes(String(get(r, k)))); return q; },
        or: (expr) => {
          const alts = String(expr).split(',').map(x => { const [k, op2, ...v] = x.split('.'); return { k, op2, v: v.join('.') }; });
          filters.push(r => alts.some(a => a.op2 === 'eq' && String(get(r, a.k)) === a.v));
          return q;
        },
        gt: () => q, gte: () => q, lt: () => q, lte: () => q, like: () => q, ilike: () => q, contains: () => q,
        order: (k, o = {}) => { order = { k, asc: o.ascending !== false }; return q; },
        limit: (x) => { limit = x; return q; },
        range: (a, b) => { limit = b - a + 1; return q; },
        single: async () => { const r = await run(); return { data: (Array.isArray(r) ? r[0] : r) ?? null, error: null }; },
        maybeSingle: async () => { const r = await run(); return { data: (Array.isArray(r) ? r[0] : r) ?? null, error: null }; },
        then: (ok, bad) => run().then(data => ({ data, error: null })).then(ok, bad),
      };
      const match = (r) => filters.every(f => f(r));
      async function run() {
        const rows = rowsOf(table);
        if (op === 'insert') {
          const list = (Array.isArray(payload) ? payload : [payload]).map(r => ({ id: r.id ?? globalThis.crypto.randomUUID(), created_at: new Date(Date.now() + ++n).toISOString(), updated_at: new Date(Date.now() + n).toISOString(), ...r }));
          rows.push(...list);
          return list;
        }
        if (op === 'upsert') {
          // PostgREST's upsert: a row matching on the conflict columns is updated in place, else inserted.
          const out = [];
          for (const r of Array.isArray(payload) ? payload : [payload]) {
            const have = rows.find(x => conflict.every(k => String(x[k]) === String(r[k])));
            if (have) { Object.assign(have, r, { updated_at: new Date(Date.now() + ++n).toISOString() }); out.push(have); continue; }
            const row = { id: r.id ?? globalThis.crypto.randomUUID(), created_at: new Date(Date.now() + ++n).toISOString(), updated_at: new Date(Date.now() + n).toISOString(), ...r };
            rows.push(row);
            out.push(row);
          }
          return out;
        }
        if (op === 'update') { const hit = rows.filter(match); for (const r of hit) Object.assign(r, payload); return hit; }
        if (op === 'delete') { const keep = rows.filter(r => !match(r)); tables[table] = keep; return []; }
        let out = rows.filter(match);
        if (order) out = [...out].sort((a, b) => (String(get(a, order.k) ?? '') < String(get(b, order.k) ?? '') ? -1 : 1) * (order.asc ? 1 : -1));
        return out.slice(0, limit);
      }
      return q;
    },
  };
}
