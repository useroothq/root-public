// What each dashboard bridge call reads (GET-1247): ownable.schema(), ownable.query(object, options)
// and ownable.aggregate(object, spec), as one read-only API request each.
const OBJECT_KEY = /^[a-z][a-z0-9_]{0,79}$/;
const STANDARD = new Set(['company', 'person', 'deal']);
export interface DashboardDataRequest { path: string; body?: Record<string, unknown> }

/**
 * The API read behind one bridge call: ownable.schema(), ownable.query(object, options) or
 * ownable.aggregate(object, spec). Only declared objects; only read routes.
 */
export function dashboardDataRequest(method: string, args: Record<string, unknown>, sources: string[]): DashboardDataRequest {
  if (method === 'schema') return { path: '/api/fields' };
  // Objections (GET-1383): read from memory, not a table: ownable.query("objections", { since }).
  if (method === 'query' && args.object === 'objections' && sources.includes('objections')) {
    const options = (args.options && typeof args.options === 'object' && !Array.isArray(args.options) ? args.options : {}) as Record<string, unknown>;
    if (Object.keys(options).some(k => k !== 'since')) throw new Error('Unsupported query option.');
    const since = options.since === undefined || options.since === null ? 'quarter' : String(options.since);
    if (!/^(week|month|quarter|year|\d{1,3}d|\d{4}-\d{2}-\d{2})$/.test(since)) throw new Error('Invalid period.');
    return { path: `/api/objections?since=${encodeURIComponent(since)}` };
  }
  if (args.object === 'objections') throw new Error('Objections are read with ownable.query("objections", { since }).');
  if (!['query', 'aggregate'].includes(method) || typeof args.object !== 'string' || !sources.includes(args.object)) throw new Error('This data source is not declared by the dashboard.');
  const object = args.object;
  if (!OBJECT_KEY.test(object)) throw new Error('Invalid object.');
  if (method === 'aggregate') {
    // Totals and charts (GET-1247): counted on the server, for custom objects.
    if (STANDARD.has(object)) throw new Error('ownable.aggregate works on custom objects; use ownable.query for company, person and deal.');
    const spec = args.spec ?? {};
    if (typeof spec !== 'object' || Array.isArray(spec)) throw new Error('Invalid aggregate spec.');
    const s = spec as Record<string, unknown>;
    if (Object.keys(s).some(k => !['group_by', 'metrics', 'filters', 'q', 'archived'].includes(k))) throw new Error('Unsupported aggregate option.');
    if (JSON.stringify(s).length > 20000) throw new Error('Aggregate spec too large.');
    return { path: `/api/fields/aggregate/${encodeURIComponent(object)}`, body: s };
  }
  if (args.options != null && (typeof args.options !== 'object' || Array.isArray(args.options))) throw new Error('Invalid options.');
  const options = (args.options ?? {}) as Record<string, unknown>;
  const custom = !STANDARD.has(object);
  const allowed = custom ? ['limit', 'offset', 'filters', 'sort', 'q'] : ['limit', 'offset'];
  if (Object.keys(options).some(k => !allowed.includes(k))) throw new Error('Unsupported query option.');
  const max = custom ? 1000 : 200;
  const limit = options.limit === undefined ? (custom ? undefined : 200) : Number(options.limit);
  const offset = options.offset === undefined ? 0 : Number(options.offset);
  if ((limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > max)) || !Number.isInteger(offset) || offset < 0 || offset > 100000) throw new Error('Invalid pagination.');
  if (object === 'company') return { path: `/api/companies/list?space=company&limit=${limit}&offset=${offset}` };
  if (object === 'person') return { path: `/api/contacts?limit=${limit}&offset=${offset}` };
  if (object === 'deal') return { path: `/v2/deals?limit=${limit}&offset=${offset}` };
  // A custom object pages on the server (GET-1247): {records, total}. No limit is every record.
  const params = new URLSearchParams();
  if (limit !== undefined) params.set('limit', String(limit));
  if (offset) params.set('offset', String(offset));
  if (options.filters !== undefined) {
    if (!Array.isArray(options.filters)) throw new Error('Invalid filters.');
    params.set('filter', JSON.stringify(options.filters));
  }
  if (options.sort !== undefined) {
    if (typeof options.sort !== 'string' && !Array.isArray(options.sort)) throw new Error('Invalid sort.');
    params.set('sort', typeof options.sort === 'string' ? options.sort : JSON.stringify(options.sort));
  }
  if (options.q !== undefined) {
    if (typeof options.q !== 'string') throw new Error('Invalid search.');
    params.set('q', options.q);
  }
  const qs = params.toString();
  return { path: `/api/fields/records/${encodeURIComponent(object)}${qs ? `?${qs}` : ''}` };
}
