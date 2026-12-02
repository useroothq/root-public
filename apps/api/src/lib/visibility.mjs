import { wholeWorkspacePath } from './routeAccess.mjs';
import { getSupabaseClient, getVisibilityScope, resolveFocus, visibleBook, workspaceIsOpen, privateHiddenIds, withoutPrivate } from '@useroothq/core';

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
export async function requestBook(supabase, workspaceId, req) {
  const hidden = await requestHidden(supabase, workspaceId, req);
  if (req.viewerScope === 'admin') return withoutPrivate(null, hidden);
  if (req.workspaceId === workspaceId && req.openVisibility === true) return withoutPrivate(null, hidden);
  if (req.bookWorkspaceId === workspaceId) return withoutPrivate(req.book, hidden);
  return withoutPrivate(await visibleBook(supabase, workspaceId, requestViewer(req)), hidden);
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
