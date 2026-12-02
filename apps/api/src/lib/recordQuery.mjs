// Paging, filters, sorts and aggregates over a custom object's records (GET-1247).
//
// GET /api/fields/records/:object?limit=&offset=&sort=&filter=&q= and POST /api/fields/aggregate/:object
// both read through this file: it turns what a person or an agent asked for into the shapes the SQL
// functions in supabase/migrations/2026_11_09_records_page.sql take, checked against the object's
// fields and links. The same rules also run here in JS, for the two cases the SQL can't answer:
// a database without the functions yet (the old path), and lookups and rollups, which are worked out
// in the API after the read. They are the app's own rules (fieldsModel.ts passes() and applySorts()).
//
// A key names what a filter, sort or grouping reads:
//   "name" | "created" (or "created_at") | "<field key>" or "field.<field key>"
//   | "out:<link key>" / "in:<link key>" (the link's names as this object sees them) | "link:<link key>"
// Pure: no database, no request.

import { COMPUTED_TYPES } from './fieldRegistry.mjs';

export const FILTER_OPS = ['contains', 'not_contains', 'is', 'is_not', 'empty', 'not_empty', 'gt', 'lt', 'after', 'before'];
export const METRIC_FNS = ['count', 'sum', 'avg', 'min', 'max'];
export const MAX_SORTS = 3;
export const MAX_FILTERS = 20;
const NUMERIC = new Set(['number', 'currency']);

/** What a query is checked against: the object, its live fields and the live links that touch it. */
export function queryContext(object, fieldRows = [], linkRows = []) {
  return {
    object,
    fields: fieldRows.filter(f => f.object === object && !f.archived_at),
    links: linkRows.filter(l => !l.archived_at && !l.standard && (l.from_object === object || l.to_object === object)),
  };
}

/**
 * A key as the SQL reads it, or { error }. `id` is the key as a row is read in JS ("field.x", "out:k").
 * A lookup or rollup comes back `computed`: it has no claim to read, so the API works it out.
 */
export function resolveKey(input, ctx) {
  const raw = typeof input === 'string' ? input.trim() : '';
  if (!raw) return { error: 'bad_key' };
  if (raw === 'name') return { id: 'name', sql: { kind: 'name' }, type: 'text' };
  if (raw === 'created' || raw === 'created_at') return { id: 'created', sql: { kind: 'created' }, type: 'date' };
  const link = /^(out|in|link):([a-z0-9_]{1,80})$/.exec(raw);
  if (link) {
    const def = ctx.links.find(l => l.key === link[2]);
    if (!def) return { error: 'bad_key', key: raw };
    let dir = link[1];
    if (dir === 'link') dir = def.from_object === ctx.object ? 'out' : 'in';
    if ((dir === 'out' && def.from_object !== ctx.object) || (dir === 'in' && def.to_object !== ctx.object)) return { error: 'bad_key', key: raw };
    return { id: `${dir}:${def.key}`, sql: { kind: 'link', type: `link:${def.key}`, dir }, type: 'text', link: true };
  }
  const key = raw.startsWith('field.') ? raw.slice('field.'.length) : raw;
  const field = ctx.fields.find(f => f.key === key);
  if (!field) return { error: 'bad_key', key: raw };
  const type = COMPUTED_TYPES.includes(field.type) ? field.config?.result_type ?? 'text' : field.type;
  if (COMPUTED_TYPES.includes(field.type)) return { id: `field.${key}`, field, type, computed: true };
  return { id: `field.${key}`, sql: { kind: 'field', prop: `field.${key}` }, field, type };
}

const UNIT_MS = { d: 86_400_000, w: 7 * 86_400_000 };
/**
 * A date a filter compares with, as an ISO string: an absolute date or time, "today", "now", or a
 * relative one like "-30d", "-2w", "-6m", "-1y" (from now). null when it reads as neither.
 */
export function resolveDate(value, now = new Date()) {
  const s = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!s) return null;
  if (s === 'now') return now.toISOString();
  if (s === 'today') return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  const rel = /^([+-]?\d{1,4})\s*([dwmy])$/.exec(s);
  if (rel) {
    const n = Number(rel[1]);
    const d = new Date(now.getTime());
    if (rel[2] === 'm') d.setUTCMonth(d.getUTCMonth() + n);
    else if (rel[2] === 'y') d.setUTCFullYear(d.getUTCFullYear() + n);
    else d.setTime(d.getTime() + n * UNIT_MS[rel[2]]);
    return d.toISOString();
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const t = Date.parse(value.trim());
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const asJson = (v) => {
  if (typeof v !== 'string') return v;
  try { return JSON.parse(v); } catch { return undefined; }
};
const hasValue = (v) => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && String(v).trim() !== '');
const needsValue = (op) => op !== 'empty' && op !== 'not_empty';
const toNum = (v) => (typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : Number(String(v ?? '').replace(/[,\s$€£]/g, '')));

/**
 * Filters as the SQL takes them, and as the JS rules take them: { sql, js, computed, error }.
 * `sql` leaves out the filters on lookups and rollups; those are in `computed` (JS only).
 * A filter that needs a value and has none is dropped, as the app drops it.
 */
export function parseFilters(input, ctx, now = new Date()) {
  const list = input === undefined || input === null || input === '' ? [] : asJson(input);
  if (!Array.isArray(list)) return { error: 'bad_filter' };
  if (list.length > MAX_FILTERS) return { error: 'too_many_filters' };
  const sql = [], js = [], computed = [];
  for (const f of list) {
    if (!f || typeof f !== 'object') return { error: 'bad_filter' };
    const op = f.op ?? (Array.isArray(f.in) ? 'is' : f.equals !== undefined ? 'is' : null);
    if (!FILTER_OPS.includes(op)) return { error: 'bad_filter_op', op: f.op ?? null };
    const key = resolveKey(f.key ?? f.field, ctx);
    if (key.error) return { error: 'bad_filter_key', key: f.key ?? f.field ?? null };
    const value = f.value ?? f.in ?? f.equals;
    if (needsValue(op) && !hasValue(value)) continue;
    const jsFilter = { key: key.id, type: key.type, op, value: Array.isArray(value) ? value.map(String) : value === undefined ? undefined : String(value) };
    const out = { ...key.sql, op };
    if (op === 'after' || op === 'before') {
      const ts = resolveDate(Array.isArray(value) ? value[0] : String(value), now);
      if (!ts) return { error: 'bad_filter_date', key: f.key ?? f.field };
      out.ts = ts;
      jsFilter.value = ts;
    } else if (op === 'gt' || op === 'lt') {
      const n = toNum(Array.isArray(value) ? value[0] : value);
      if (!Number.isFinite(n)) return { error: 'bad_filter_number', key: f.key ?? f.field };
      out.num = n;
    } else if (needsValue(op)) {
      const values = (Array.isArray(value) ? value : [value]).map(v => String(v).trim().toLowerCase());
      out.values = op === 'contains' || op === 'not_contains' ? [values[0]] : values;
      out.typed = NUMERIC.has(key.type);
    }
    js.push(jsFilter);
    if (key.computed) computed.push(jsFilter);
    else sql.push(out);
  }
  return { sql, js, computed };
}

/** Sorts: "status:desc,created" or [{ key, dir }]. { sql, js, computed, error } like parseFilters. */
export function parseSorts(input, ctx) {
  let list = [];
  if (Array.isArray(input)) list = input;
  else if (typeof input === 'string' && input.trim()) {
    const json = input.trim().startsWith('[') ? asJson(input) : undefined;
    list = Array.isArray(json) ? json : input.split(',').map(s => { const [key, dir] = s.split(':'); return { key: key?.trim(), dir: dir?.trim() }; });
  } else if (input !== undefined && input !== null && input !== '') return { error: 'bad_sort' };
  if (list.length > MAX_SORTS) return { error: 'too_many_sorts' };
  const sql = [], js = [];
  let computed = false;
  for (const s of list) {
    const key = resolveKey(s?.key ?? s?.field, ctx);
    if (key.error) return { error: 'bad_sort_key', key: s?.key ?? s?.field ?? null };
    const dir = s?.dir === 'desc' ? 'desc' : 'asc';
    if (s?.dir && !['asc', 'desc'].includes(s.dir)) return { error: 'bad_sort_dir' };
    js.push({ key: key.id, dir });
    if (key.computed) computed = true;
    else sql.push({ ...key.sql, dir });
  }
  return { sql, js, computed };
}

const intParam = (v, { min = 0, max = Infinity } = {}) => {
  if (v === undefined || v === null || v === '') return { value: null };
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) return { error: true };
  return { value: n };
};

/**
 * GET /records/:object's query: { limit, offset, q, archived, filters, sorts, inJs, error }.
 * No limit is every record. `inJs` is true when a filter or sort reads a lookup or rollup: then the
 * SQL reads every record that passes the other filters, and the API filters, sorts and pages.
 */
export function parseListQuery(query = {}, ctx, { maxLimit = 50000, now = new Date() } = {}) {
  const limit = intParam(query.limit, { min: 1, max: maxLimit });
  if (limit.error) return { error: 'bad_limit' };
  const offset = intParam(query.offset, { min: 0, max: 10_000_000 });
  if (offset.error) return { error: 'bad_offset' };
  const filters = parseFilters(query.filter ?? query.filters, ctx, now);
  if (filters.error) return filters;
  const sorts = parseSorts(query.sort, ctx);
  if (sorts.error) return sorts;
  const q = typeof query.q === 'string' ? query.q.trim().slice(0, 200) : '';
  return {
    limit: limit.value, offset: offset.value ?? 0, q, archived: query.archived === '1' || query.archived === true,
    filters, sorts, inJs: filters.computed.length > 0 || sorts.computed,
  };
}

/**
 * POST /aggregate/:object's body: { group_by, metrics, filters, q, archived }, checked. Returns
 * { group, metrics, filters, q, archived, groupId, error }. Lookups and rollups can't be grouped,
 * summed or filtered on here (they are worked out after a read): `computed_not_supported`.
 */
export function parseAggregateSpec(body = {}, ctx, { now = new Date() } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'bad_spec' };
  let group = null, groupId = null;
  const by = body.group_by ?? body.groupBy ?? null;
  if (by !== null && by !== undefined && by !== '') {
    if (typeof by !== 'string') return { error: 'bad_group_by' };
    const month = /^month:(.+)$/.exec(by);
    if (month) {
      const key = resolveKey(month[1], ctx);
      if (key.error || key.link) return { error: 'bad_group_by', group_by: by };
      if (key.computed) return { error: 'computed_not_supported', group_by: by };
      if (key.sql.kind !== 'created' && key.type !== 'date') return { error: 'bad_group_by', group_by: by };
      group = { kind: 'month', key: key.sql };
      groupId = `month:${key.id}`;
    } else {
      const key = resolveKey(by, ctx);
      if (key.error) return { error: 'bad_group_by', group_by: by };
      if (key.computed) return { error: 'computed_not_supported', group_by: by };
      if (key.sql.kind === 'created') { group = { kind: 'month', key: key.sql }; groupId = 'month:created'; }
      else { group = key.sql; groupId = key.id; }
    }
  }
  const rawMetrics = body.metrics === undefined ? [{ fn: 'count' }] : body.metrics;
  if (!Array.isArray(rawMetrics) || rawMetrics.length > 10) return { error: 'bad_metrics' };
  const metrics = [];
  for (const m of rawMetrics) {
    if (!m || !METRIC_FNS.includes(m.fn)) return { error: 'bad_metric_fn', fn: m?.fn ?? null };
    if (m.fn === 'count') { metrics.push({ fn: 'count' }); continue; }
    const key = resolveKey(m.field, ctx);
    if (key.error || !key.field) return { error: 'bad_metric_field', field: m.field ?? null };
    if (key.computed) return { error: 'computed_not_supported', field: m.field };
    metrics.push({ fn: m.fn, prop: key.sql.prop, as: `${m.fn}_${key.field.key}` });
  }
  const filters = parseFilters(body.filters ?? body.filter, ctx, now);
  if (filters.error) return filters;
  if (filters.computed.length) return { error: 'computed_not_supported' };
  return {
    group, groupId, metrics, filters, q: typeof body.q === 'string' ? body.q.trim().slice(0, 200) : '',
    archived: body.archived === true || body.archived === '1',
  };
}

// ---- The same rules in JS: fieldsModel.ts passes() and applySorts() ----

const isEmpty = (v) => v === null || v === undefined || (typeof v === 'string' && v.trim() === '') || (Array.isArray(v) && v.length === 0);
const asText = (v) => (Array.isArray(v) ? v.join(' ') : v === null || v === undefined ? '' : String(v)).toLowerCase();
const asList = (v) => (Array.isArray(v) ? v.map(String) : isEmpty(v) ? [] : [String(v)]);
const toTime = (v) => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? Date.parse(v) : NaN);

/** Whether a value passes one JS filter ({ key, type, op, value }). */
export function passesFilter(f, v) {
  if (f.op === 'empty') return isEmpty(v);
  if (f.op === 'not_empty') return !isEmpty(v);
  if (!hasValue(f.value)) return true;
  const want = f.value;
  switch (f.op) {
    case 'contains': return asText(v).includes(String(Array.isArray(want) ? want[0] : want).trim().toLowerCase());
    case 'not_contains': return !asText(v).includes(String(Array.isArray(want) ? want[0] : want).trim().toLowerCase());
    case 'is': case 'is_not': {
      const wanted = (Array.isArray(want) ? want : [want]).map(w => String(w).trim().toLowerCase());
      const hit = NUMERIC.has(f.type)
        ? wanted.some(w => toNum(v) === toNum(w))
        : asList(v === true ? 'Yes' : v === false ? 'No' : v).some(x => wanted.includes(x.toLowerCase()));
      return f.op === 'is' ? hit : !hit;
    }
    case 'gt': return !isEmpty(v) && toNum(v) > toNum(Array.isArray(want) ? want[0] : want);
    case 'lt': return !isEmpty(v) && toNum(v) < toNum(Array.isArray(want) ? want[0] : want);
    case 'after': return !isEmpty(v) && toTime(v) > Date.parse(want);
    case 'before': return !isEmpty(v) && toTime(v) < Date.parse(want);
    default: return true;
  }
}

/** A record's value for a key id ("name", "created", "field.x", "out:k"), as the table reads it. */
export function valueOfKey(row, id) {
  if (id === 'name') return row.name;
  if (id === 'created') return row.created_at;
  if (id.startsWith('field.')) return row.values?.[id.slice('field.'.length)];
  return (row.links?.[id] ?? []).map(x => x.name);
}

export function applyFilters(rows, filters) {
  if (!filters?.length) return rows;
  return rows.filter(r => filters.every(f => passesFilter(f, valueOfKey(r, f.key))));
}

export function applySearch(rows, q) {
  const needle = (q ?? '').trim().toLowerCase();
  return needle ? rows.filter(r => String(r.name ?? '').toLowerCase().includes(needle)) : rows;
}

const sortable = (v) => {
  if (isEmpty(v)) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (Array.isArray(v)) return v.map(String).join(', ').toLowerCase();
  return String(v).toLowerCase();
};

/** Rows in the order of `sorts`; empty values go last either way. Stable. */
export function applySorts(rows, sorts) {
  if (!sorts?.length) return rows;
  return rows.map((r, i) => ({ r, i })).sort((a, b) => {
    for (const s of sorts) {
      const x = sortable(valueOfKey(a.r, s.key));
      const y = sortable(valueOfKey(b.r, s.key));
      if (x === y) continue;
      if (x === null) return 1;
      if (y === null) return -1;
      const c = typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), undefined, { numeric: true });
      if (c !== 0) return s.dir === 'desc' ? -c : c;
    }
    return a.i - b.i;
  }).map(x => x.r);
}

const numberOf = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (typeof v !== 'string') return null;
  const s = v.replace(/[,\s$€£]/g, '');
  return /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d{1,3})?$/.test(s) ? Number(s) : null;
};

/**
 * The aggregate over records already read (the path without the SQL function): the same groups and
 * metrics records_aggregate answers. `spec` is parseAggregateSpec's output.
 */
export function aggregateRows(rows, spec) {
  const groups = new Map();
  const add = (grp, label, r) => {
    const k = grp ?? '\u0000';
    if (!groups.has(k)) groups.set(k, { group: grp, label, rows: new Map() });
    groups.get(k).rows.set(r.id, r);
  };
  for (const r of rows) {
    const g = spec.group;
    if (!g) add(null, null, r);
    else if (g.kind === 'month') {
      const v = g.key.kind === 'created' ? r.created_at : r.values?.[g.key.prop.slice('field.'.length)];
      const t = typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? new Date(Date.parse(v)) : null;
      const m = t && Number.isFinite(t.getTime()) ? `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}` : null;
      add(m, null, r);
    } else if (g.kind === 'link') {
      const linked = r.links?.[`${g.dir}:${g.type.slice('link:'.length)}`] ?? [];
      if (!linked.length) add(null, null, r);
      for (const x of linked) add(x.id, x.name, r);
    } else {
      const v = g.kind === 'name' ? r.name : r.values?.[g.prop.slice('field.'.length)];
      const items = Array.isArray(v) && v.length ? v : [v];
      for (const item of items) {
        const s = item === true ? 'true' : item === false ? 'false' : isEmpty(item) ? null : String(item).trim();
        add(s || null, s || null, r);
      }
    }
  }
  const out = [...groups.values()].map(({ group, label, rows: members }) => {
    const row = { group, label: label ?? group, count: members.size };
    for (const m of spec.metrics.filter(x => x.fn !== 'count')) {
      const nums = [...members.values()].map(r => numberOf(r.values?.[m.prop.slice('field.'.length)])).filter(n => n !== null);
      row[m.as] = !nums.length ? null
        : m.fn === 'sum' ? nums.reduce((a, b) => a + b, 0)
        : m.fn === 'avg' ? Math.round((nums.reduce((a, b) => a + b, 0) / nums.length) * 100) / 100
        : m.fn === 'min' ? Math.min(...nums) : Math.max(...nums);
    }
    return row;
  });
  return out.sort((a, b) => b.count - a.count || (a.group === null ? 1 : b.group === null ? -1 : String(a.group).localeCompare(String(b.group))));
}
