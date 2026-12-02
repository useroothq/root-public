// The Views log (GET-1220): who opened which record, page or document, when, and from where.
//
// One row per view in view_log (migration 2026_11_08_view_log.sql). The detail reads call
// logView(req, kind, id) once they know the caller may see the thing; the in-app agent's read
// tools call logAgentViews. The Logs drawer's Views tab reads the rows (routes/api/viewLog.mjs),
// owners and admins only.
//
// Never in the way of a read. A row is enqueued after the response has gone out, and only when it
// succeeded (a 404 is not a view). It goes into the same batching writer as the per-key request log
// (apiRequestLog.mjs): flushed every 2s or at 100 rows, every failure logged and swallowed, a missing
// table quiet. A lost row is acceptable; a failed read because of logging is not.
//
// What a row holds: ids, kinds, the route PATTERN and the first part of the IP. Never a name, a
// title, a search term or any content. Names are looked up when the tab reads, so a renamed or
// private record reads as it is now.
//
// Less noise: the same actor opening the same thing from the same place within 10 minutes is one
// view (per process; a second API instance may write a second row, which is fine). A list read is
// one row with list_count. An agent call writes at most AGENT_VIEW_CAP rows, then one for the rest.

import { getSupabaseClient } from '@useroothq/core';
import { createRequestLogBuffer, ipPrefix, routePattern } from './apiRequestLog.mjs';

export const COLLAPSE_MS = 10 * 60_000;
export const AGENT_VIEW_CAP = 25;
const COLLAPSE_MAX = 20_000;
const ID_MAX = 300;
// The workspace key's stand-in viewer (packages/core readContext NO_CONTENT_VIEWER): not a person.
const NO_CONTENT_VIEWER = '00000000-0000-0000-0000-000000000001';

const BASE_KINDS = new Set(['company', 'person', 'deal', 'document', 'page', 'meeting']);
const RECORD_KIND = /^record:[a-z][a-z0-9_]{0,62}$/;

/** company, person, deal, document, page, meeting, or record:<object key>. */
export const isViewKind = (k) => typeof k === 'string' && (BASE_KINDS.has(k) || RECORD_KIND.test(k));

/** The view kind of an entity row ({ type, object }), or null for one that is not a record anyone opens. */
export function viewKindOf(entity) {
  if (!entity || typeof entity !== 'object') return null;
  if (entity.type === 'record') return isViewKind(`record:${entity.object}`) ? `record:${entity.object}` : null;
  return ['company', 'person', 'deal'].includes(entity.type) ? entity.type : null;
}

function header(req, name) {
  if (typeof req.get === 'function') return req.get(name) ?? null;
  return req.headers?.[name.toLowerCase()] ?? null;
}

const realUser = (id) => (typeof id === 'string' && id && id !== NO_CONTENT_VIEWER ? id : null);

/**
 * Who is reading, off an authenticated request. A key acting as a person is an api_key with that
 * person; a key with no person is a workspace_key; an OAuth token is an oauth_app. Anything else
 * signed in is a person in the app. Null when nobody is.
 */
export function viewActor(req) {
  if (!req || typeof req !== 'object') return null;
  if (req.apiKeyId) {
    const owner = req.noContent ? null : realUser(req.memberUserId);
    const mcp = req.clientType === 'mcp' || String(header(req, 'X-Root-Client') || '').toLowerCase() === 'mcp';
    return {
      actor_kind: req.isOAuth ? 'oauth_app' : owner ? 'api_key' : 'workspace_key',
      actor_user_id: owner,
      api_key_id: req.apiKeyId,
      surface: mcp ? 'mcp' : 'api',
    };
  }
  const user = realUser(req.internalUserId) ?? realUser(req.memberUserId);
  if (!user) return null;
  return { actor_kind: 'person', actor_user_id: user, api_key_id: null, surface: 'app' };
}

function cleanId(id) {
  if (id == null) return null;
  if (typeof id !== 'string' && typeof id !== 'number') return undefined;
  const s = String(id).trim();
  return s ? s.slice(0, ID_MAX) : null;
}

function cleanCount(count) {
  const n = Number(count);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.round(n), 2_147_483_647) : null;
}

/** One view_log row, or null when there is nothing to log (no actor, no workspace, a bad kind or id). */
export function buildViewRow(req, kind, id, { count = null, workspaceId = null, actor = null, route = null, at = null } = {}) {
  if (!isViewKind(kind)) return null;
  const who = actor ?? viewActor(req);
  const ws = req?.apiKeyWorkspaceId ?? req?.workspaceId ?? workspaceId;
  if (!who || typeof ws !== 'string' || !ws) return null;
  const target = cleanId(id);
  if (target === undefined) return null;
  const listCount = count == null ? null : cleanCount(count);
  if (!target && listCount == null) return null;
  return {
    workspace_id: ws,
    ...who,
    target_kind: kind,
    target_id: target,
    list_count: target ? null : listCount,
    route: (route ?? (req ? routePattern(req) : null))?.slice(0, 120) ?? null,
    ip_prefix: req ? ipPrefix(req.ip) : null,
    at: at ?? new Date().toISOString(),
  };
}

/** Remembers recent views so a repeat within the window is dropped. Bounded: the oldest go first. */
export function createViewCollapser({ windowMs = COLLAPSE_MS, max = COLLAPSE_MAX, now = () => Date.now() } = {}) {
  const seen = new Map();
  const keyOf = (r) => [r.workspace_id, r.actor_kind, r.actor_user_id ?? '', r.api_key_id ?? '', r.surface,
    r.target_kind, r.target_id ?? `list:${r.route ?? ''}`].join('|');
  return {
    /** True when this view should be written (and remembers it), false for a repeat. */
    fresh(row) {
      const k = keyOf(row);
      const t = now();
      const last = seen.get(k);
      if (last != null && t - last < windowMs) return false;
      seen.delete(k);
      seen.set(k, t);
      if (seen.size > max) {
        for (const [key, at] of seen) {
          if (seen.size <= max && t - at < windowMs) break;
          seen.delete(key);
        }
      }
      return true;
    },
    size: () => seen.size,
  };
}

/**
 * The logger, with its sink injected (tests) or the default buffer into view_log. Nothing here
 * throws to a caller.
 */
export function createViewLogger({ enqueue, now = () => Date.now(), logger = console } = {}) {
  const collapser = createViewCollapser({ now });
  const write = (row) => {
    try {
      if (row && collapser.fresh(row)) (enqueue ?? defaultEnqueue)(row);
    } catch (err) {
      logger.error('[viewLog] write failed:', err?.message ?? err);
    }
  };

  /** Log a view of one thing (id) or a list (id null, opts.count). Returns whether it was taken. */
  function logView(req, kind, id, opts = {}) {
    try {
      const row = buildViewRow(req, kind, id, opts);
      if (!row) return false;
      const res = req.res;
      if (!res || typeof res.once !== 'function') { write(row); return true; }
      res.once('finish', () => {
        try {
          if (res.statusCode >= 200 && res.statusCode < 400) write({ ...row, at: new Date().toISOString() });
        } catch (err) {
          logger.error('[viewLog] finish failed:', err?.message ?? err);
        }
      });
      return true;
    } catch (err) {
      logger.error('[viewLog] logView failed:', err?.message ?? err);
      return false;
    }
  }

  /**
   * The in-app agent's reads: targets [{ kind, id }] it opened, or one list { kind, count }. Logged
   * as the agent, for the person whose turn it was. At most AGENT_VIEW_CAP rows per call.
   */
  function logAgentViews(call) {
    try {
      const { workspaceId, userId = null, tool, targets = [], list = null } = call ?? {};
      const actor = { actor_kind: 'agent', actor_user_id: realUser(userId), api_key_id: null, surface: 'agent' };
      const route = `agent:${String(tool ?? '').slice(0, 60)}`;
      const opts = { workspaceId, actor, route };
      if (list) write(buildViewRow(null, list.kind, null, { ...opts, count: list.count }));
      const uniq = [];
      const keys = new Set();
      for (const t of Array.isArray(targets) ? targets : []) {
        const k = `${t?.kind}|${t?.id}`;
        if (!t?.id || keys.has(k)) continue;
        keys.add(k);
        uniq.push(t);
      }
      for (const t of uniq.slice(0, AGENT_VIEW_CAP)) write(buildViewRow(null, t.kind, t.id, opts));
      const rest = uniq.slice(AGENT_VIEW_CAP);
      if (rest.length) write(buildViewRow(null, rest[0].kind, null, { ...opts, count: rest.length }));
    } catch (err) {
      logger.error('[viewLog] agent views failed:', err?.message ?? err);
    }
  }

  return { logView, logAgentViews };
}

// ── What an in-app agent tool opened ─────────────────────────────────────────

/** The read tools whose results are logged, and how. A new read tool is added here. */
export const AGENT_VIEW_TOOLS = ['get_account', 'get_context', 'read_intelligence', 'read_document', 'list_documents', 'query'];

/**
 * What one agent tool call opened, read off its result: { targets: [{ kind, id }], list? }.
 * Nothing for a refusal, an error, a redacted account or a repeat read within the turn.
 */
export function agentViewTargets(tool, out, input = {}) {
  const none = { targets: [] };
  if (!out || typeof out !== 'object' || out.error || out.redacted || out.already_read) return none;
  const one = (kind, id) => (kind && id ? { targets: [{ kind, id }] } : none);
  switch (tool) {
    case 'get_account': return one(viewKindOf({ type: out.type }), out.entity_id);
    case 'get_context': return one(viewKindOf(out.entity), out.entity?.id);
    case 'read_intelligence': return one('company', out.account_id);
    case 'read_document':
      // A document we wrote is a document; a transcript or a note is the call it came from.
      if (out.source === 'docs' || !out.source_ref) return one('document', out.document_id);
      return one('meeting', out.source_ref);
    case 'list_documents':
      return Array.isArray(out.documents) && out.documents.length ? { targets: [], list: { kind: 'document', count: out.documents.length } } : none;
    case 'query': {
      const n = Number(out.returned ?? (Array.isArray(out.items) ? out.items.length : 0));
      const kind = input?.scope?.type === 'company' ? 'company' : 'person';
      return n > 0 ? { targets: [], list: { kind, count: n } } : none;
    }
    default: return none;
  }
}

/** Log what one agent tool call opened. Never throws, never changes the result. */
export function logAgentToolViews({ workspaceId, userId = null, tool, input, output }, logger = shared) {
  try {
    if (!AGENT_VIEW_TOOLS.includes(tool)) return;
    const { targets, list = null } = agentViewTargets(tool, output, input);
    if (targets.length || list) logger.logAgentViews({ workspaceId, userId, tool, targets, list });
  } catch (err) {
    console.error('[viewLog] agent tool views failed:', err?.message ?? err);
  }
}

let buffer = null;
function defaultEnqueue(row) {
  if (!buffer) {
    buffer = createRequestLogBuffer({
      label: 'viewLog',
      insert: (batch) => getSupabaseClient().from('view_log').insert(batch),
    });
  }
  buffer.enqueue(row);
}

/** Flush what is buffered (tests, and a graceful shutdown if one is ever wired). */
export function flushViewLog() {
  return buffer ? buffer.flush() : Promise.resolve(0);
}

const shared = createViewLogger();

/** Log that this request opened `kind` `id` (or a list: id null, { count }). Fire and forget. */
export const logView = shared.logView;
/** Log what one in-app agent tool call opened. Fire and forget. */
export const logAgentViews = shared.logAgentViews;
