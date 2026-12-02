// Reading the Views log (GET-1220) for the Logs drawer's Views tab: the rows, newest first, with
// who and what named as they are now, filtered by person, record and source, and as CSV.
//
// Names are looked up here, never stored on the row. A teammate's personal record (GET-1143) reads
// as "a private record": no name, no id, and filtering on its id finds nothing, so the log never
// tells an admin what a teammate's private record is called or that it was opened. A document only
// its writer (or the people it was shared with) can read is private the same way.
//
// view_log not there yet (the migration is applied by hand): an empty list, not an error.

import { privateHiddenIds } from '@useroothq/core';
import { afterCursorFilter, nextCursor, parseCursor } from './keysetCursor.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DIGITS = /^\d{1,19}$/;
export const SURFACES = ['app', 'api', 'mcp', 'agent'];
export const PAGE = 100;
export const CSV_MAX = 5_000;
const IN_CHUNK = 200;
const ENTITY_KINDS = new Set(['company', 'person', 'deal']);

const isMissingTable = (e) => /42P01|PGRST20[45]|does not exist|Could not find the/i
  .test(`${e?.message ?? e} ${e?.code ?? ''}`);

/** ?actor=user:<id>|key:<id>&target=&surface=&before=&limit=&format=csv → the filters, or { error }. */
export function parseViewsQuery(q = {}) {
  const csv = q.format === 'csv';
  const out = { actor: null, target: null, surface: null, csv, limit: csv ? CSV_MAX : PAGE };
  // user:<uuid> (a person, in the app, through their key or through the agent) or key:<uuid>.
  if (q.actor != null && q.actor !== '') {
    const m = /^(user|key):(.+)$/.exec(String(q.actor));
    if (!m || !UUID.test(m[2])) return { error: 'invalid_actor' };
    out.actor = { by: m[1], id: m[2].toLowerCase() };
  }
  if (q.target != null && q.target !== '') {
    const t = String(q.target).trim();
    if (t.length > 300 || /[(),"\\]/.test(t)) return { error: 'invalid_target' };
    out.target = t;
  }
  if (q.surface != null && q.surface !== '') {
    if (!SURFACES.includes(String(q.surface))) return { error: 'invalid_surface' };
    out.surface = String(q.surface);
  }
  if (!csv && q.limit != null && q.limit !== '') {
    const n = Number(q.limit);
    if (!Number.isInteger(n) || n < 1) return { error: 'invalid_limit' };
    out.limit = Math.min(n, PAGE);
  }
  const before = parseCursor(q.before, { idPattern: DIGITS });
  if (before.error) return { error: before.error };
  out.before = before;
  return out;
}

const chunks = (ids) => {
  const out = [];
  for (let i = 0; i < ids.length; i += IN_CHUNK) out.push(ids.slice(i, i + IN_CHUNK));
  return out;
};

async function rowsIn(sb, table, cols, ws, col, ids, extra = (q) => q) {
  const out = [];
  for (const part of chunks([...new Set(ids)])) {
    try {
      const { data, error } = await extra(sb.from(table).select(cols).eq('workspace_id', ws).in(col, part));
      if (!error) out.push(...(data ?? []));
    } catch { /* a name we could not read stays blank */ }
  }
  return out;
}

/** Names for the entity ids: the list rows first, then a `name` claim (custom records). */
async function entityNames(sb, ws, ids) {
  const names = new Map();
  if (!ids.length) return names;
  for (const r of await rowsIn(sb, 'entity_list_rows', 'entity_id, name', ws, 'entity_id', ids)) {
    if (r.name && !names.has(r.entity_id)) names.set(r.entity_id, r.name);
  }
  const rest = ids.filter((id) => !names.has(id));
  if (rest.length) {
    const claims = await rowsIn(sb, 'claims', 'entity_id, value', ws, 'entity_id', rest,
      (q) => q.eq('property', 'name').is('invalid_at', null));
    for (const c of claims) {
      const v = c.value && typeof c.value === 'object' && 'value' in c.value ? c.value.value : c.value;
      if (typeof v === 'string' && v.trim() && !names.has(c.entity_id)) names.set(c.entity_id, v.trim());
    }
  }
  return names;
}

/** Titles for document ids, and which ones this viewer may not read (only-me or shared-with files). */
async function documentNames(sb, ws, ids, viewer) {
  const names = new Map();
  const hidden = new Set();
  const uuids = ids.filter((id) => UUID.test(id));
  if (!uuids.length) return { names, hidden };
  for (const f of await rowsIn(sb, 'workspace_context_files', 'id, title, visibility, created_by, shared_user_ids', ws, 'id', uuids)) {
    const mine = viewer && f.created_by === viewer;
    const sharedWithMe = viewer && Array.isArray(f.shared_user_ids) && f.shared_user_ids.includes(viewer);
    if (!mine && (f.visibility === 'boxes' || (f.visibility === 'people' && !sharedWithMe))) hidden.add(f.id);
    else names.set(f.id, f.title);
  }
  const rest = uuids.filter((id) => !names.has(id) && !hidden.has(id));
  for (const d of await rowsIn(sb, 'documents', 'id, title, subject_entity_id', ws, 'id', rest)) {
    if (d.title) names.set(d.id, d.title);
    if (d.subject_entity_id) names.set(`subject:${d.id}`, d.subject_entity_id);
  }
  return { names, hidden };
}

async function actorNames(sb, ws, userIds, keyIds) {
  const users = new Map();
  const keys = new Map();
  for (const part of chunks([...new Set(userIds)])) {
    try {
      const { data } = await sb.from('users').select('id, name, email').in('id', part);
      for (const u of data ?? []) users.set(u.id, u.name || u.email || null);
    } catch { /* blank */ }
  }
  for (const k of await rowsIn(sb, 'api_keys', 'id, name', ws, 'id', keyIds)) keys.set(k.id, k.name);
  return { users, keys };
}

/** A page label for a brain page id ("<slug>/<path>"): the path. */
const pageName = (id) => (typeof id === 'string' && id.includes('/') ? id.slice(id.indexOf('/') + 1) : id);

/**
 * One page of the log for an owner or admin. `hiddenIds` is injectable for tests; by default it is
 * privateHiddenIds for this viewer.
 * → { views: [{ id, at, actor, surface, target, list_count, route }], next_before }
 */
export async function loadViews(sb, { workspaceId, viewerUserId = null, actor = null, target = null, surface = null,
  before = { at: null, id: null }, limit = PAGE, hiddenIds = null } = {}) {
  const hidden = hiddenIds ?? (await privateHiddenIds(sb, workspaceId, viewerUserId)).ids;
  // Filtering on a private record's id would say whether, when and by whom it was opened.
  if (target && hidden.has(target)) return { views: [], next_before: null };

  let q = sb.from('view_log')
    .select('id, at, actor_kind, actor_user_id, api_key_id, surface, target_kind, target_id, list_count, route')
    .eq('workspace_id', workspaceId);
  if (actor) q = q.eq(actor.by === 'key' ? 'api_key_id' : 'actor_user_id', actor.id);
  if (target) q = q.eq('target_id', target);
  if (surface) q = q.eq('surface', surface);
  if (before?.at && before.id) q = q.or(afterCursorFilter('at', before.at, before.id));
  else if (before?.at) q = q.lt('at', before.at);
  const { data, error } = await q.order('at', { ascending: false }).order('id', { ascending: false }).limit(limit);
  if (error) {
    if (isMissingTable(error)) return { views: [], next_before: null };
    throw new Error(`view_log: ${error.message}`);
  }
  const rows = data ?? [];

  const ofKind = (pred) => [...new Set(rows.filter((r) => r.target_id && pred(r.target_kind)).map((r) => r.target_id))];
  const entityIds = ofKind((k) => ENTITY_KINDS.has(k) || String(k).startsWith('record:')).filter((id) => UUID.test(id));
  const docIds = ofKind((k) => k === 'document');
  const [names, docs, who] = await Promise.all([
    entityNames(sb, workspaceId, entityIds.filter((id) => !hidden.has(id))),
    documentNames(sb, workspaceId, docIds, viewerUserId),
    actorNames(sb, workspaceId,
      rows.map((r) => r.actor_user_id).filter(Boolean),
      rows.map((r) => r.api_key_id).filter(Boolean)),
  ]);

  const views = rows.map((r) => {
    // A document written about a teammate's private record is private too.
    const docSubject = r.target_kind === 'document' ? docs.names.get(`subject:${r.target_id}`) : null;
    const isPrivate = !!r.target_id && (hidden.has(r.target_id)
      || (r.target_kind === 'document' && (docs.hidden.has(r.target_id) || (docSubject && hidden.has(docSubject)))));
    const name = isPrivate || !r.target_id ? null
      : r.target_kind === 'document' ? docs.names.get(r.target_id) ?? null
        : r.target_kind === 'page' ? pageName(r.target_id)
          : names.get(r.target_id) ?? null;
    return {
      id: String(r.id),
      at: r.at,
      actor: {
        kind: r.actor_kind,
        user_id: r.actor_user_id ?? null,
        name: r.actor_user_id ? who.users.get(r.actor_user_id) ?? null : null,
        key_id: r.api_key_id ?? null,
        key_name: r.api_key_id ? who.keys.get(r.api_key_id) ?? null : null,
      },
      surface: r.surface,
      target: { kind: r.target_kind, id: isPrivate ? null : r.target_id ?? null, name, private: isPrivate },
      list_count: r.list_count ?? null,
      route: r.route ?? null,
    };
  });
  return { views, next_before: nextCursor(rows, limit, 'at') };
}

// ── CSV ──────────────────────────────────────────────────────────────────────

const SURFACE_LABEL = { app: 'App', api: 'API', mcp: 'MCP', agent: 'Agent' };
const KIND_LABEL = { company: 'Company', person: 'Person', deal: 'Deal', document: 'Document', page: 'Page', meeting: 'Call' };

export const kindLabel = (k) => KIND_LABEL[k] ?? (String(k).startsWith('record:') ? String(k).slice(7).replace(/_/g, ' ') : String(k ?? ''));

/** Who, in words: the person, else the key's name, else what kind of caller it was. */
export function actorLabel(a) {
  if (a.kind === 'agent') return a.name ? `Agent for ${a.name}` : 'Agent';
  if (a.kind === 'workspace_key') return a.key_name ? `${a.key_name} (workspace key)` : 'Workspace key';
  if (a.kind === 'oauth_app') return a.key_name ?? 'Connected app';
  if (a.kind === 'api_key') return a.name ? `${a.name}${a.key_name ? ` (${a.key_name})` : ''}` : a.key_name ?? 'API key';
  return a.name ?? 'Someone';
}

/** What, in words: a private record, a list, or the thing's name. */
export function targetLabel(v) {
  if (v.target.private) return 'a private record';
  if (!v.target.id) return `${v.list_count ?? 0} ${kindLabel(v.target.kind).toLowerCase()} records`;
  return v.target.name ?? kindLabel(v.target.kind);
}

const cell = (v) => {
  let s = v == null ? '' : String(v);
  // A cell that starts like a formula is read as text by a spreadsheet.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function viewsCsv(views) {
  const lines = [['When', 'Who', 'Kind', 'Opened', 'Record id', 'Source'].join(',')];
  for (const v of views) {
    lines.push([v.at, actorLabel(v.actor), kindLabel(v.target.kind), targetLabel(v), v.target.id ?? '', SURFACE_LABEL[v.surface] ?? v.surface]
      .map(cell).join(','));
  }
  return `${lines.join('\r\n')}\r\n`;
}
