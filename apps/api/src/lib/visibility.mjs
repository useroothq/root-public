import { wholeWorkspacePath } from './routeAccess.mjs';
import { getSupabaseClient, getVisibilityScope, resolveFocus, visibleBook, workspaceIsOpen, privateHiddenIds, withoutPrivate, inBook, ExceptSet } from '@useroothq/core';

// The rule lives in core's policy module (GET-1060). These are the request-shaped helpers on top.
export { getVisibilityScope, entityVisibleToMember, viewerVisibleAccountSet, memberVisibleAccounts, visibleBook, inBook, forgetPrivateIds, ExceptSet } from '@useroothq/core';

// A webhook is a team destination: it is sent every account's events, whoever made it. On a closed
// workspace that is more than a member may read, so only an admin may create or test one there
// (GET-1066). Sends the 403 and returns true when the caller is such a member.
export async function refuseTeamFeedToMember(supabase, workspaceId, req, res) {
  const { restrict } = await getVisibilityScope(supabase, workspaceId, req);
  if (!restrict) return false;
  res.status(403).json({
    error: 'admin_key_required',
    detail: 'This workspace is closed: a webhook is sent every account\'s events, so only an admin can create or test one.',
  });
  return true;
}

// The caller's book as a Set of ids, or null when they read the whole workspace (admin, open
// workspace, no viewer). For readers that filter many rows at once: see visibleBook in core. Auth
// worked it out once for the request's own workspace.
//
// Whoever asks, someone else's personal records are not in it (GET-1143). An admin and an open
// workspace read the whole workspace but those; a workspace key reads as the team, which owns none.
//
// What auth worked out (admin, the dial, the book) is for the request's own workspace only. A route
// that reads a record's workspace rather than the one the request named reads the caller's seat
// there: admin in one workspace is not admin in another (GET-1757).
export async function requestBook(supabase, workspaceId, req) {
  const hidden = await requestHidden(supabase, workspaceId, req);
  if (scopeKnown(req, workspaceId)) {
    if (req.viewerScope === 'admin') return withoutPrivate(null, hidden);
    if (req.workspaceId === workspaceId && req.openVisibility === true) return withoutPrivate(null, hidden);
    if (req.bookWorkspaceId === workspaceId) return withoutPrivate(req.book, hidden);
  } else {
    const { restrict } = await getVisibilityScope(supabase, workspaceId, { internalUserId: req.internalUserId, memberUserId: req.memberUserId });
    if (!restrict) return withoutPrivate(null, hidden);
  }
  return withoutPrivate(await visibleBook(supabase, workspaceId, requestViewer(req)), hidden);
}

/** Did auth work out this request's scope for this workspace? A request built in code carries a
 *  scope and names no workspace. A session that named no workspace carries none: its seat is read. */
function scopeKnown(req, workspaceId) {
  return req.viewerScope != null && (req.workspaceId == null || req.workspaceId === workspaceId);
}

// The kinds of record a book holds. A custom record, a note or the workspace itself is no one
// account's, so only the personal rule applies to it.
const BOOK_TYPES = new Set(['person', 'company', 'deal']);

/** May this request open this one record (GET-1757)? A person, company or deal must be in the
 *  caller's book; anything else only must not be a teammate's personal record. For a detail page or
 *  a write on one record: answer 404 when not. */
export async function requestOpens(supabase, workspaceId, req, entityId, type) {
  if (!entityId) return true;
  if (!BOOK_TYPES.has(type)) return requestSees(supabase, workspaceId, req, entityId);
  return inBook(await requestBook(supabase, workspaceId, req), entityId);
}

/** Every id this request may not open, as one Set (GET-1757): teammates' personal records and, on a
 *  closed workspace, every person, company and deal outside the caller's book. For readers that take
 *  a list of ids to leave out (records_page's p_hidden) rather than a book. A failed read throws. */
export async function requestUnopenable(supabase, workspaceId, req) {
  // Once per request and workspace: a route may ask from several places.
  const memo = (req.unopenableMemo ??= new Map());
  if (!memo.has(workspaceId)) {
    const p = unopenable(supabase, workspaceId, req);
    memo.set(workspaceId, p);
    p.catch(() => memo.delete(workspaceId));
  }
  return memo.get(workspaceId);
}

async function unopenable(supabase, workspaceId, req) {
  const [book, hidden] = await Promise.all([requestBook(supabase, workspaceId, req), requestHidden(supabase, workspaceId, req)]);
  // The whole workspace, or the whole workspace but personal records: the hidden ids say it all.
  if (!book || book instanceof ExceptSet) return hidden;
  const out = new Set(hidden);
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('entities').select('id').eq('workspace_id', workspaceId)
      .in('type', [...BOOK_TYPES]).order('id').range(from, from + PAGE - 1);
    if (error) throw error;
    for (const e of data ?? []) if (!book.has(e.id)) out.add(e.id);
    if ((data ?? []).length < PAGE) break;
  }
  return out;
}

/** Which of these ids this request may open, for rows whose record type the caller doesn't know:
 *  reads each id's type, then answers like requestOpens. A failed read throws. */
export async function openableIds(supabase, workspaceId, req, ids) {
  const list = [...new Set((ids ?? []).filter(Boolean))];
  const out = new Set();
  if (!list.length) return out;
  const keep = await requestOpener(supabase, workspaceId, req);
  for (let i = 0; i < list.length; i += 200) {
    const { data, error } = await supabase.from('entities').select('id, type').eq('workspace_id', workspaceId).in('id', list.slice(i, i + 200));
    if (error) throw error;
    for (const e of data ?? []) if (keep(e.id, e.type)) out.add(e.id);
  }
  return out;
}

/** A filter for many rows at once: `keep(id, type)` answers like requestOpens without a read per row. */
export async function requestOpener(supabase, workspaceId, req) {
  const [book, hidden] = await Promise.all([requestBook(supabase, workspaceId, req), requestHidden(supabase, workspaceId, req)]);
  return (id, type) => !id || (BOOK_TYPES.has(type) ? inBook(book, id) : !hidden.has(id));
}

/** Who a request reads as: the person, or null for a workspace key (the team). */
export function requestViewer(req) {
  return req.noContent ? null : req.memberUserId ?? req.internalUserId ?? null;
}

/** The ids this request may not see because they are a teammate's personal records (GET-1143). */
export async function requestHidden(supabase, workspaceId, req) {
  return (await privateHiddenIds(supabase, workspaceId, requestViewer(req))).ids;
}

/** Can this request see this one record? For a detail page: answer 404 when not (GET-1143). */
export async function requestSees(supabase, workspaceId, req, entityId) {
  if (!entityId) return true;
  return !(await requestHidden(supabase, workspaceId, req)).has(entityId);
}

// Read the dial and, on a closed workspace, the caller's book, once per request. Auth calls this, so
// a failed read is answered there as a 503 rather than inside a route as an empty list.
export async function attachBook(supabase, req) {
  if (req.viewerScope === 'admin') return;
  req.openVisibility = await workspaceIsOpen(supabase, req.workspaceId);
  if (req.openVisibility) return;
  req.book = await visibleBook(supabase, req.workspaceId, req.memberUserId ?? req.internalUserId ?? null);
  req.bookWorkspaceId = req.workspaceId;
}

// After attachBook: a member of a closed workspace asking for a whole-workspace read. Sends the 403
// and returns true.
export function refuseWholeWorkspace(req, res) {
  if (req.bookWorkspaceId !== req.workspaceId || !wholeWorkspacePath(req)) return false;
  res.status(403).json({ error: 'admin_key_required', detail: 'This workspace is closed: this covers every account, so it takes an admin.' });
  return true;
}

// resolveFocus for a caller: a name that matches several records only lists the ones they may see,
// so an ambiguous answer can't name an account outside their book (GET-1060).
export async function resolveFocusFor(req, supabase, workspaceId, focus) {
  const r = await resolveFocus(supabase, workspaceId, focus);
  if (r?.status !== 'ambiguous') return r;
  const book = await requestBook(supabase, workspaceId, req);
  if (!book) return r;
  const candidates = (r.candidates ?? []).filter(c => book.has(c.entity_id));
  if (!candidates.length) return { status: 'not_found' };
  return { ...r, candidates };
}

// A queue with no account on it can't be cut to a book, so on a closed workspace it takes an admin.
// Sends the 403 and returns true when the caller is a member.
export async function refuseTeamQueueToMember(supabase, workspaceId, req, res) {
  if (!workspaceId) {
    res.status(400).json({ error: 'workspace_required' });
    return true;
  }
  const { restrict } = await getVisibilityScope(supabase, workspaceId, req);
  if (!restrict) return false;
  res.status(403).json({ error: 'admin_key_required', detail: 'This workspace is closed: this covers every account, so it takes an admin.' });
  return true;
}
