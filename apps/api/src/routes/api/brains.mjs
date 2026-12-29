// /api/brains — the workspace's brains (GET-431). v1 has one, the GTM brain.
//
// Transport only: what a brain is made of and how a page is built lives in
// packages/core/src/db/brains.ts. The one thing decided here is who may write — reading is
// for every member, saving a page is for workspace admins, because a playbook page is the GTM
// profile the ICP model scores every account against.

import { Router } from 'express';
import {
  getSupabaseClient, readContextFromReq, listBrains, getBrain, brainTree, readBrainPage, writeBrainPage,
  isWritablePath, playbookSectionFor, ensureGtmBrain, proposalPath, proposalParts, closeProposal, searchBrain, gtmBrain,
} from '@useroothq/core';
import { sendBrainError } from '../../lib/gtmBrain.mjs';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { getVisibilityScope } from '../../lib/visibility.mjs';
import { writeWorkspaceFact } from '../v2/workspaceFacts.mjs';
import { logView } from '../../lib/viewLog.mjs';

export const brainsRouter = Router();

// Who is reading, for the raw-visibility rule an internal meeting's notes follow (GET-443):
// an open workspace (the default) lets every member read them, a closed one the host and admins.
async function viewerCtx(supabase, req) {
  const { open } = await getVisibilityScope(supabase, req.workspaceId, req);
  return readContextFromReq({ workspaceId: req.workspaceId, memberUserId: req.memberUserId, viewerScope: req.viewerScope, openVisibility: open });
}

const wsFrom = (req) => req.query.workspaceId ?? req.body?.workspaceId;
const isAdmin = (req) => req.viewerScope === 'admin';

function withWorkspace(handler) {
  return async (req, res) => {
    try {
      if (!wsFrom(req)) return res.status(400).json({ error: 'workspaceId_required' });
      return await handler(req, res, getSupabaseClient());
    } catch (err) {
      console.error(`[${req.method} /api/brains${req.path}]`, err);
      return res.status(500).json({ error: 'internal_error' });
    }
  };
}

async function loadBrain(supabase, req, res) {
  const slug = String(req.params.slug ?? '');
  const brain = slug === 'gtm'
    ? await ensureGtmBrain(supabase, req.workspaceId)
    : await getBrain(supabase, req.workspaceId, slug);
  if (!brain || brain.archived_at) { res.status(404).json({ error: 'not_found' }); return null; }
  return brain;
}

// GET /api/brains — list all active brains in the workspace (with kind, is_default, proposed counts).
brainsRouter.get('/', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  const brains = await gtmBrain.listWorkspaceBrains(supabase, req.workspaceId)
    .catch(() => listBrains(supabase, req.workspaceId));
  return res.json({ brains, can_edit: isAdmin(req) });
}));

// POST /api/brains — create a new secondary brain in the workspace (admins only).
brainsRouter.post('/', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'forbidden' });
  const b = req.body ?? {};
  try {
    const brain = await gtmBrain.createWorkspaceBrain(supabase, req.workspaceId, {
      name: b.name,
      slug: b.slug ?? null,
      kind: b.kind ?? 'product',
      github_repo: b.github_repo ?? null,
      scope_summary: b.scope_summary ?? '',
      share_icp: Boolean(b.share_icp),
      charter: b.charter ?? '',
      createdBy: req.internalUserId ?? null,
    });
    return res.status(201).json({ brain });
  } catch (err) {
    return sendBrainError(res, err, 'POST /api/brains');
  }
}));

// GET /api/brains/:slug — the brain and its tree.
brainsRouter.get('/:slug', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  const tree = await brainTree(supabase, req.workspaceId, brain);
  return res.json({ brain, tree, can_edit: isAdmin(req) });
}));

// PATCH /api/brains/:slug { name?, kind?, scope_summary?, charter?, github_repo? } — rename or edit a brain (admins only).
brainsRouter.patch('/:slug', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'forbidden' });
  const b = req.body ?? {};
  try {
    const updated = await gtmBrain.updateWorkspaceBrain(supabase, req.workspaceId, req.params.slug, {
      ...(b.name !== undefined ? { name: b.name } : {}),
      ...(b.kind !== undefined ? { kind: b.kind } : {}),
      ...(b.scope_summary !== undefined ? { scope_summary: b.scope_summary } : {}),
      ...(b.charter !== undefined ? { charter: b.charter } : {}),
      ...(b.github_repo !== undefined ? { github_repo: b.github_repo } : {}),
    });
    return res.json({ brain: updated });
  } catch (err) {
    return sendBrainError(res, err, 'PATCH /api/brains/:slug');
  }
}));

// DELETE /api/brains/:slug — delete a secondary brain (admins only; primary brain cannot be deleted).
brainsRouter.delete('/:slug', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'forbidden' });
  try {
    const result = await gtmBrain.deleteWorkspaceBrain(supabase, req.workspaceId, req.params.slug);
    return res.json(result);
  } catch (err) {
    return sendBrainError(res, err, 'DELETE /api/brains/:slug');
  }
}));

// GET /api/brains/:slug/page?path= — one page, as markdown, with its links.
brainsRouter.get('/:slug/page', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  const path = String(req.query.path ?? 'Overview');
  const page = await readBrainPage(supabase, req.workspaceId, brain, path, await viewerCtx(supabase, req));
  if (!page) return res.status(404).json({ error: 'not_found' });
  logView(req, 'page', `${brain.slug}/${page.path ?? path}`);
  return res.json({ page: { ...page, editable: page.editable && isAdmin(req) } });
}));

// PUT /api/brains/:slug/page { path, body } — save the page's next version.
// A playbook is its GTM profile section, so it is written there; everything else is a document.
// Live pages (Overview, indexes, Insights) are refused: the extractor writes insights, nobody else.
brainsRouter.put('/:slug/page', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'forbidden' });
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  const path = String(req.body?.path ?? '').trim();
  const body = String(req.body?.body ?? '');

  const section = playbookSectionFor(path);
  if (section) {
    if (!body.trim()) return res.status(400).json({ error: 'body_required' });
    await writeWorkspaceFact(supabase, req.workspaceId, { section, content: body, mode: 'replace', source: 'user', confidence: 1 });
  } else if (isWritablePath(path)) {
    await writeBrainPage(supabase, req.workspaceId, brain, { path, body, writtenBy: 'user', authorUserId: req.internalUserId ?? null });
  } else {
    return res.status(400).json({ error: 'path_not_writable' });
  }
  const page = await readBrainPage(supabase, req.workspaceId, brain, path, await viewerCtx(supabase, req));
  return res.json({ page });
}));

// POST /api/brains/:slug/proposal { path, action: 'apply' | 'dismiss' } — a playbook's proposed next
// version (GET-470). Apply writes it into the playbook through the GTM profile, as any playbook edit;
// either way the proposal closes (kept, no longer shown).
brainsRouter.post('/:slug/proposal', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  if (!isAdmin(req)) return res.status(403).json({ error: 'forbidden' });
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  const path = String(req.body?.path ?? '');
  const action = req.body?.action === 'apply' ? 'apply' : req.body?.action === 'dismiss' ? 'dismiss' : null;
  const section = playbookSectionFor(path);
  if (!section || !action) return res.status(400).json({ error: 'bad_request' });
  const playbook = path.replace(/^Playbooks\//, '');
  const { data: rows, error } = await supabase.from('documents').select('id, sections, created_at')
    .eq('workspace_id', req.workspaceId).eq('kind', 'brain_page').eq('brain_id', brain.id)
    .eq('brain_path', proposalPath(playbook)).eq('status', 'live').limit(1);
  if (error) throw error;
  const doc = rows?.[0];
  if (!doc) return res.status(404).json({ error: 'no_proposal' });
  if (action === 'apply') {
    const { proposed } = proposalParts(doc);
    if (!proposed.trim()) return res.status(400).json({ error: 'empty_proposal' });
    await writeWorkspaceFact(supabase, req.workspaceId, { section, content: proposed, mode: 'replace', source: 'user', confidence: 1 });
  }
  await closeProposal(supabase, req.workspaceId, doc.id);
  const page = await readBrainPage(supabase, req.workspaceId, brain, path, await viewerCtx(supabase, req));
  return res.json({ page, action });
}));

// GET /api/brains/:slug/search?q= — the brain by what it says (GET-471).
brainsRouter.get('/:slug/search', verifySupabaseAuth, withWorkspace(async (req, res, supabase) => {
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  const q = String(req.query.q ?? '').trim();
  if (q.length < 2) return res.json({ results: [] });
  return res.json({ results: await searchBrain(supabase, req.workspaceId, brain, q) });
}));

