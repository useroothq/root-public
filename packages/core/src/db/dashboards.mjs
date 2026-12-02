// Saved, externally authored Company Brain dashboards. Every read and write is tenant-scoped.
export const DASHBOARD_COLUMNS = 'id, title, description, source, data_sources, visibility, kind, version, created_at, updated_at, created_by, owner:users!dashboards_created_by_fkey(id,name,profile_picture_url)';
export const DASHBOARD_RUNTIME = {
  format: 'html', version: 1,
  instructions: 'Create a complete self-contained HTML document with inline CSS and JavaScript. No external URLs, imports, packages, network requests, forms or navigation. Use SVG or canvas for charts. Pick the kind. kind "dashboard" is a live view someone comes back to: a grid of tiles. kind "report" is a saved answer to one question: a headline that states the finding, two to four stat cards, then the charts or tables behind it. Build with the built-in blocks, never your own styling for these: <div class="ownable-grid"> holds tiles; each tile is <section class="ownable-tile"> (add ownable-span-2, ownable-span-3 or ownable-span-4 to widen it on a 4-column grid; stats are 1 wide, charts 2) with <h3 class="ownable-tile-title">Win rate</h3> first. A number tile: <div class="ownable-stat"><div class="ownable-stat-value">24%</div><div class="ownable-stat-sub">Flat vs. Q2</div></div>; mark a change with ownable-down (red, with ↓) or ownable-up (green, with ↑) on the sub line. A report starts with <h1 class="ownable-headline">Enterprise-heavy projects the strongest bookings</h1>, then a ownable-grid of number tiles, then chart tiles. Charts: use window.ownable.chart, never hand-drawn SVG: ownable.chart.line(element, {labels:[...], series:[{name, values:[...]}], format:"money"|"percent"|"number", area:true}) and ownable.chart.bar(element, {labels, series:[...], stacked:true, format}). They draw the axes, grid, legend, palette and hover tooltips. Tables use ownable-table. The look is minimal: plain tiles, thin borders, one short title per tile, no colors beyond the chart palette. The artifact follows light and dark mode: never set a page or tile background or a fixed text color; when you need a color, use the kit tokens (var(--o-text), var(--o-muted), var(--o-border), var(--o-tile), var(--o-c1) to var(--o-c6)). window.ownable.theme() says "light" or "dark", and an ownable:theme event fires when it changes. The app header already names the artifact, so a dashboard has no title of its own. The page has a Filter above the artifact: read window.ownable.filters ({period, since}; since is a YYYY-MM-DD day or null for all time) and limit every time-based number, chart and list to records after since, e.g. a filter {key:"created", op:"after", value: since} or a date check on last_activity_at. The artifact reloads when the Filter changes. Omit hero headings, eyebrow labels, marketing copy, explanatory subtitles, decorative icons, insight paragraphs and generated-by footers. Prioritize the charts and records. Charts must show useful hover and keyboard-focus tooltips for each data point or segment, with source name, value and units. Provide restrained hover highlighting and visible keyboard focus. Use the built-in ownable-toolbar, ownable-tabs, ownable-tab (role tab, aria-selected), ownable-table-wrap, ownable-table and ownable-col-label CSS classes for tabs and tables consistent with the app. Tables use 34px headers, 42px rows, 13px cell text and vertical grid borders. Do not add your own metadata/status toolbar: the app supplies breadcrumb actions. Use tabs or compact filters only when functional. Use window.ownable.schema() for the data model. For totals, counts, sums, averages and every chart, use window.ownable.aggregate(object, spec): the server counts all records, so the numbers are right however many there are. spec = {group_by?, metrics?, filters?, q?}: group_by is null (one total), a field key (e.g. "status"), "link:<link key>" (one group per linked record, its name as label), or "month:created_at" / "month:<date field>"; metrics is a list of {fn:"count"} or {fn:"sum"|"avg"|"min"|"max", field:"<number field>"} (default [{fn:"count"}]). It returns {groups:[{group, label, count, sum_<field>...}]}, biggest count first; a record with no value is the group null. Example: ownable.aggregate("lead", {group_by:"status", metrics:[{fn:"count"},{fn:"sum", field:"volume"}]}). Use window.ownable.query(object, {limit, offset, filters?, sort?, q?}) only for lists of records you show; never fetch a whole object to count it in the browser. Declare every object you query or aggregate in data_sources. Filters, for both: [{key, op, value}] with key a field key, "name", "created" or "link:<link key>", and op one of is, is_not, contains, not_contains, empty, not_empty, gt, lt, after, before (after/before take a date or a relative one like "-30d", "-6m"). sort is "<key>:desc" or "<key>". Queries return the existing API response, not necessarily an array; inspect its shape first. Standard objects: company, person, deal (query only, limit up to 200). Custom objects use their schema key; query returns {records:[{id,name,values,links}], total}, limit up to 1000, and without limit every record. Lookups and rollups are in values but cannot be grouped, summed or filtered by aggregate. Never embed private data or credentials in HTML: shared dashboards load data with each viewer’s current permissions. Handle loading, empty, error and truncated/paginated results. No AI is run inside the app. Updates require the current version; a conflict means re-read before editing.',
  methods: ['ownable.schema()', 'ownable.chart.line(element, {labels, series, format?, area?})', 'ownable.chart.bar(element, {labels, series, stacked?, format?})', 'ownable.aggregate(object, {group_by?, metrics?, filters?, q?})', 'ownable.query(object, {limit?, offset?, filters?, sort?, q?})'],
};
export function dashboardInput(input, { partial = false } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Object.assign(new Error('invalid_dashboard'), {status:400});
  const out = {};
  for (const key of ['title', 'html', 'description', 'source']) {
    if (input[key] === undefined && partial) continue;
    const value = input[key] ?? (key === 'source' ? 'External AI' : '');
    const max = key === 'html' ? 500000 : key === 'description' ? 2000 : 160;
    if (typeof value !== 'string' || value.length > max || (['title', 'html'].includes(key) && !value.trim())) {
      throw Object.assign(new Error('invalid_' + key), {status:400});
    }
    out[key] = value.trim();
  }
  if (input.data_sources !== undefined || !partial) {
    const sources = input.data_sources ?? [];
    if (!Array.isArray(sources) || sources.length > 30 || sources.some(s => typeof s !== 'string' || !/^[a-z][a-z0-9_]{0,79}$/.test(s))) {
      throw Object.assign(new Error('invalid_data_sources'), {status:400});
    }
    out.data_sources = [...new Set(sources)];
  }
  // A dashboard or a report (GET-1324). Left out, the table's default keeps it a dashboard.
  if (input.kind !== undefined) {
    if (!['dashboard', 'report'].includes(input.kind)) throw Object.assign(new Error('invalid_kind'), {status:400});
    out.kind = input.kind;
  }
  // Private (only its maker) or workspace (GET-1253). Left out, the table's default keeps it shared.
  if (input.visibility !== undefined) {
    if (!['private', 'workspace'].includes(input.visibility)) throw Object.assign(new Error('invalid_visibility'), {status:400});
    out.visibility = input.visibility;
  }
  if (partial && !Object.keys(out).length) throw Object.assign(new Error('empty_update'), {status:400});
  return out;
}
/** Can this person see this dashboard? A private one is its maker's alone; a key with no person sees shared ones. Pure. */
export const canSeeDashboard = (d, userId) => (d?.visibility ?? 'workspace') !== 'private' || (!!userId && d.created_by === userId);
export async function listDashboards(db, workspaceId, {userId = null} = {}) {
  const {data,error} = await db.from('dashboards').select(DASHBOARD_COLUMNS).eq('workspace_id',workspaceId).order('updated_at',{ascending:false}).limit(500);
  if (error) throw error;
  return (data ?? []).filter(d => canSeeDashboard(d, userId)).slice(0, 200);
}
export async function getDashboard(db, workspaceId, id, {userId = null} = {}) {
  const {data,error} = await db.from('dashboards').select(DASHBOARD_COLUMNS + ', html').eq('workspace_id',workspaceId).eq('id',id).maybeSingle();
  if (error) throw error;
  return data && canSeeDashboard(data, userId) ? data : null;
}
export async function createDashboard(db, workspaceId, userId, input) {
  const values = dashboardInput(input);
  const {data,error} = await db.from('dashboards').insert({...values,workspace_id:workspaceId,created_by:userId ?? null}).select(DASHBOARD_COLUMNS + ', html').single();
  if (error) throw error;
  return data;
}
export async function updateDashboard(db, workspaceId, id, input, {userId = null} = {}) {
  if (!Number.isInteger(input?.version) || input.version < 1) throw Object.assign(new Error('version_required'),{status:400});
  const values = dashboardInput(input,{partial:true});
  // Someone else's private dashboard doesn't exist for this person; who sees one is its maker's call.
  const current = await getDashboard(db,workspaceId,id,{userId});
  if (!current) throw Object.assign(new Error('not_found'),{status:404});
  if (values.visibility !== undefined && current.created_by !== userId) throw Object.assign(new Error('only_its_maker_changes_who_sees_it'),{status:403});
  const {data,error} = await db.from('dashboards').update(values).eq('workspace_id',workspaceId).eq('id',id).eq('version',input.version).select(DASHBOARD_COLUMNS + ', html').maybeSingle();
  if (error) throw error;
  if (!data) {
    const exists = await getDashboard(db,workspaceId,id,{userId});
    throw Object.assign(new Error(exists ? 'version_conflict' : 'not_found'),{status:exists ? 409 : 404});
  }
  return data;
}
