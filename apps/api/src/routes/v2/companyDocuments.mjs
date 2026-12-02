// /v2/wiki, for agents (GET-1117; /v2/company-documents until GET-1183, still an alias): the Wiki pages this
// reader may see, and how an operator's agent pushes one in. The MCP's `wiki` tool reads and pushes here. A key with no person
// behind it reads only what everyone may read, and pushes nothing.
import { Router } from 'express';
import { getSupabaseClient, readableContextFiles, pushDocument, pushOwnPage, deleteContextFile, validateContextFile, logChange, oneLine, rolesOf, accessLabel, NO_CONTENT_VIEWER } from '@useroothq/core';
import { allowQueryParams } from '../../lib/v2Query.mjs';
import { normalizeBrief } from '@useroothq/core';
import { resolveTeamAndPlan } from '../../lib/access.mjs';
import { catalogFor, keptCurrentByDocument, briefOut, setKeptCurrent } from '../../lib/keptCurrentDocs.mjs';
import { logView } from '../../lib/viewLog.mjs';

export const companyDocumentsV2Router = Router();

const reader = (req) => {
  const person = req.memberUserId && !req.noContent && req.memberUserId !== NO_CONTENT_VIEWER ? req.memberUserId : null;
  return { userId: person, admin: req.viewerScope === 'admin' };
};
const readFiles = async (req) => {
  const sb = getSupabaseClient(), who = reader(req);
  return readableContextFiles(sb, req.workspaceId, { ...who, roles: who.userId ? await rolesOf(sb, req.workspaceId, who.userId) : [] });
};
const summary = (f) => ({ id: f.id, title: oneLine(f.title), folder: oneLine(f.folder ?? 'Library'), shared: f.visibility === 'workspace' ? 'everyone' : f.visibility === 'operators' ? 'operators' : f.visibility === 'people' ? 'specific people' : 'only me', updated_at: f.updated_at });
const wrap = (label, fn) => async (req, res) => {
  try { return await fn(req, res); }
  catch (err) { console.error(`[${label}]`, err); return res.status(500).json({ error: 'internal_error' }); }
};

// GET /v2/wiki?q= -> { documents }, with no text; a word in q filters on title and text.
// A kept-current document (GET-1176) says so: kept_current: true.
companyDocumentsV2Router.get('/', allowQueryParams(['q']), wrap('GET /v2/company-documents', async (req, res) => {
  const files = await readFiles(req);
  const q = String(req.query.q ?? '').trim().toLowerCase();
  const hit = q ? files.filter(f => `${f.title}\n${f.body ?? ''}`.toLowerCase().includes(q)) : files;
  const kept = await keptCurrentByDocument(getSupabaseClient(), req.workspaceId);
  const pages = hit.map(f => ({ ...summary(f), kept_current: kept.get(f.id)?.routine.enabled === true }));
  return res.json({ pages, documents: pages });
}));

// GET /v2/wiki/:id -> one document with its text, and its brief when Root keeps it
// current. updated_at is what a push passes back as based_on. A file this reader can't see is a 404.
companyDocumentsV2Router.get('/:id', allowQueryParams([]), wrap('GET /v2/company-documents/:id', async (req, res) => {
  const files = await readFiles(req);
  const f = files.find(x => x.id === req.params.id);
  if (!f) return res.status(404).json({ error: 'document_not_found' });
  logView(req, 'document', f.id);
  const sb = getSupabaseClient();
  const link = (await keptCurrentByDocument(sb, req.workspaceId)).get(f.id) ?? null;
  return res.json({ ...summary(f), body: f.body ?? '', keep_current: link ? briefOut(link, await catalogFor(sb, req.workspaceId)) : null });
}));

const SHARED = { everyone: 'workspace', operators: 'operators', only_me: 'boxes', people: 'people' };

/** The people a push names, by email, as this workspace's user ids. An unknown one is refused. */
async function idsOf(sb, ws, emails = []) {
  if (!emails.length) return [];
  const wanted = [...new Set(emails.map(e => String(e).trim().toLowerCase()))];
  const { data: seats } = await sb.from('workspace_members').select('user_id').eq('workspace_id', ws);
  const { data: users } = await sb.from('users').select('id, email').in('id', (seats ?? []).map(s => s.user_id));
  const byEmail = new Map((users ?? []).map(u => [String(u.email ?? '').toLowerCase(), u.id]));
  const missing = wanted.filter(e => !byEmail.has(e));
  if (missing.length) throw Object.assign(new Error(`Not in this workspace: ${missing.join(', ')}`), { status: 400 });
  return wanted.map(e => byEmail.get(e));
}

/** The document a push of (title, folder) lands on, as pushDocument finds it, or null. */
async function pushTarget(sb, ws, uid, { title, folder }) {
  const name = String(title ?? '').trim().slice(0, 200), place = String(folder ?? '').trim().slice(0, 60);
  const { data } = await sb.from('workspace_context_files').select('id, visibility, created_by, updated_at').eq('workspace_id', ws).eq('folder', place).eq('title', name);
  return (data ?? []).find(f => f.visibility !== 'boxes' || f.created_by === uid) ?? null;
}

// POST /v2/wiki { title, folder, markdown, shared_with?, keep_current?, based_on? }
// -> 201 new, 200 next version. A new document must pass shared_with (GET-1182). keep_current { on, how, rank? } links the workflow that keeps it
// current (GET-1176); false switches it off. A push to a document Root keeps current must pass
// based_on (the updated_at it was read at): an update made since is never overwritten (409).
companyDocumentsV2Router.post('/', allowQueryParams([]), async (req, res) => {
  try {
    const { title, folder, markdown, shared_with: shared, people, teams, updates_folded, keep_current: keepRaw, based_on: basedOn } = req.body ?? {};
    const { userId, admin } = reader(req);
    if (!userId) return res.status(403).json({ error: 'person_required', detail: 'A page is pushed by a person. Use your own key.' });
    if (shared != null && !SHARED[shared]) return res.status(400).json({ error: 'bad_shared_with', detail: 'Use everyone, operators, people or only_me.' });
    // A member's agent writes only pages its person alone can open (GET-1252); sharing is for operators.
    if (!admin && ((shared != null && shared !== 'only_me') || keepRaw != null || people || teams)) {
      return res.status(403).json({ error: 'members_private_only', detail: 'A member pushes pages only they can open: use shared_with only_me. A shared or live page is pushed by a workspace owner or admin.' });
    }
    const invalid = validateContextFile({ title, folder, body: markdown });
    if (invalid) return res.status(400).json({ error: 'invalid_document', detail: invalid });
    const sb = getSupabaseClient();
    if (!admin) {
      const { file, created } = await pushOwnPage(sb, req.workspaceId, userId, { title, folder, body: markdown });
      return res.status(created ? 201 : 200).json({ ...summary(file), created });
    }
    const catalog = keepRaw != null ? await catalogFor(sb, req.workspaceId) : null;
    const keys = catalog ? new Set([...(catalog.builtin ?? []), ...(catalog.custom ?? [])].map(e => e.key)) : null;
    const brief = keepRaw === false ? false : normalizeBrief(keepRaw, k => keys?.has(String(k).split(':')[0]) ?? false);
    if (brief?.error) return res.status(400).json({ error: 'bad_keep_current', detail: brief.error });
    if (brief && shared === 'only_me') return res.status(400).json({ error: 'bad_keep_current', detail: 'A live Wiki page has to be shared: use everyone, operators or people.' });
    const target = await pushTarget(sb, req.workspaceId, userId, { title, folder });
    // A new document says who may open it (GET-1182): nothing lands with a permission nobody chose.
    if (!target && shared == null) return res.status(400).json({ error: 'shared_with_required', detail: 'Say who can open this new Wiki page: shared_with everyone, operators, people (with people emails and/or teams) or only_me. Ask the operator if they did not say.' });
    const kept = target ? (await keptCurrentByDocument(sb, req.workspaceId)).get(target.id) ?? null : null;
    if (kept?.routine.enabled && String(basedOn ?? '') !== String(target.updated_at)) {
      return res.status(409).json({ error: 'document_changed', id: target.id, updated_at: target.updated_at,
        detail: 'This is a live Wiki page and it changed since you read it. Open it with wiki { id }, fold its text into your file, and push again with based_on set to its updated_at.' });
    }
    const { file, created } = await pushDocument(getSupabaseClient(), req.workspaceId, userId, { title, folder, body: markdown, updates_folded: updates_folded === true, ...(shared ? { visibility: SHARED[shared] } : {}), ...(shared === 'people' ? { shared_user_ids: await idsOf(getSupabaseClient(), req.workspaceId, people), shared_roles: teams ?? [] } : {}) });
    // A private document stays out of a log every admin reads.
    if (file.visibility !== 'boxes') await logChange(getSupabaseClient(), req.workspaceId, userId, { action: created ? 'document_pushed' : 'document_updated', subject: `${oneLine(folder)} / ${oneLine(file.title)}`, audience: accessLabel(file) })
      .catch(e => console.warn('[company-documents] change not logged:', e?.message ?? e));
    let keepOut = null;
    if (brief !== null && brief !== undefined) {
      const { plan } = await resolveTeamAndPlan(req);
      const r = await setKeptCurrent(sb, { ws: req.workspaceId, userId, file, brief, plan, catalog, existing: kept });
      keepOut = r.error ? { error: r.error } : r.off ? { on_now: false } : { on_now: true, on: brief.on, ranked: brief.rank, rev_play_id: r.rev_play_id, created: r.created };
    }
    return res.status(created ? 201 : 200).json({ ...summary(file), created, ...(keepOut ? { keep_current: keepOut } : {}) });
  } catch (err) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    console.error('[POST /v2/company-documents]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

/**
 * Delete one document as an owner or admin (GET-1181). Its last text is kept as a version (core
 * deleteContextFile); a kept-current document's workflow is switched off first, so nothing writes to a
 * document that's gone. -> { deleted, id, title, rev_play_switched_off? }; a file this reader can't
 * see throws 404.
 */
export async function deleteCompanyDocument(sb, { ws, userId, admin, roles = [], id }) {
  const files = await readableContextFiles(sb, ws, { userId, admin, roles });
  const f = files.find(x => x.id === id);
  if (!f) throw Object.assign(new Error('document_not_found'), { status: 404 });
  // A member deletes only their own private page (GET-1252).
  if (!admin && !(f.visibility === 'boxes' && f.created_by === userId)) throw Object.assign(new Error('Only a workspace owner or admin can delete a shared page.'), { status: 403 });
  const link = (await keptCurrentByDocument(sb, ws)).get(f.id) ?? null;
  if (link?.routine.enabled) {
    const { error } = await sb.from('agent_routines').update({ enabled: false, updated_at: new Date().toISOString() }).eq('id', link.routine.id).eq('workspace_id', ws);
    if (error) throw error;
  }
  await deleteContextFile(sb, ws, userId, f.id);
  if (f.visibility !== 'boxes') await logChange(sb, ws, userId, { action: 'document_deleted', subject: `${oneLine(f.folder ?? 'Library')} / ${oneLine(f.title)}`, audience: accessLabel(f) })
    .catch(e => console.warn('[company-documents] change not logged:', e?.message ?? e));
  return { deleted: true, id: f.id, title: f.title, ...(link ? { rev_play_switched_off: link.routine.id } : {}) };
}

// DELETE /v2/wiki/:id (GET-1181): an owner or admin, with their own key.
companyDocumentsV2Router.delete('/:id', allowQueryParams([]), async (req, res) => {
  try {
    const { userId, admin } = reader(req);
    if (!userId) return res.status(403).json({ error: 'person_required', detail: 'A page is deleted by a person. Use your own key.' });
    const sb = getSupabaseClient();
    return res.json(await deleteCompanyDocument(sb, { ws: req.workspaceId, userId, admin, roles: await rolesOf(sb, req.workspaceId, userId), id: req.params.id }));
  } catch (err) {
    if (err?.status) return res.status(err.status).json({ error: err.message });
    console.error('[DELETE /v2/company-documents/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
