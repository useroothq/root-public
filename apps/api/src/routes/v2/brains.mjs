// /v2/brains — the brains, for agents (GET-442). The MCP's `pages`, `read_page` and `save_page`
// reach a brain by passing `brain`, so an agent reads the GTM brain the way it reads Pages.
//
// Same core as the app (packages/core/src/db/brains.ts), so the agent and the page can never
// disagree about what a page says. An agent may write the pages a person may write — Decisions,
// competitors, working documents, the archive, and the playbooks (through the GTM profile, as
// writeWorkspaceFact allows). Insights, the Overview and the indexes are refused:
// the background extractor writes insights, and the rest is built from what is underneath.

import { Router } from 'express';
import { getSupabaseClient, principalFromReq, readBrainPage, searchBrain } from '@useroothq/core';
import { allowQueryParams, requireAction } from '../../lib/v2Query.mjs';
import { brainReadContext, loadBrain as loadBrainBySlug, readBrainIndex, writeBrainPageAsAgent, brainPageUrl } from '../../lib/brainAccess.mjs';
import { logView } from '../../lib/viewLog.mjs';

export const brainsV2Router = Router();

// The read/write rules are shared with the in-app agent (lib/brainAccess.mjs, GET-460).
const viewerCtx = (supabase, req) => brainReadContext(supabase, req.workspaceId, req);

async function loadBrain(supabase, req, res) {
  const brain = await loadBrainBySlug(supabase, req.workspaceId, req.params.slug ?? 'gtm');
  if (!brain) { res.status(404).json({ error: 'brain_not_found' }); return null; }
  return brain;
}

const wrap = (label, fn) => async (req, res) => {
  try { return await fn(req, res, getSupabaseClient()); }
  catch (err) {
    console.error(`[${label}]`, err);
    return res.status(500).json({ error: 'internal_error' });
  }
};

// GET /v2/brains/:slug — the first read: the Overview (charter, where things stand, latest
// decisions, what the field and the team are saying) and every page with its path and kind.
const readIndex = wrap('GET /v2/brains/:slug', async (req, res, supabase) => {
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  // The first read is the index (GET-449): the catalog of every page, the accounts the brain keeps
  // coming back to, and where things are and where a new page goes. It is sent as `overview`, the
  // field every MCP already prints first, and as `index`.
  const out = await readBrainIndex(supabase, req.workspaceId, brain, await viewerCtx(supabase, req));
  return res.json({ brain: out.brain, overview: out.index, index: out.index, pages: out.pages, url: out.url });
});

// GET /v2/brains/:slug/search?q= — the pages that say it, best first, each with a snippet.
const search = wrap('GET /v2/brains/:slug/search', async (req, res, supabase) => {
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  const q = String(req.query.q ?? '').trim();
  if (!q) return res.status(400).json({ error: 'q_required' });
  const results = await searchBrain(supabase, req.workspaceId, brain, q, 15);
  return res.json({ results: results.map(h => ({ ...h, url: brainPageUrl(brain.slug, h.path) })) });
});

// GET /v2/brains/:slug/page?path= — one page as markdown, with its links.
const readPage = wrap('GET /v2/brains/:slug/page', async (req, res, supabase) => {
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  const path = String(req.query.path ?? '').trim();
  if (!path) return res.status(400).json({ error: 'path_required' });
  const page = await readBrainPage(supabase, req.workspaceId, brain, path, await viewerCtx(supabase, req));
  if (!page) return res.status(404).json({ error: 'page_not_found' });
  logView(req, 'page', `${brain.slug}/${page.path ?? path}`);
  return res.json({ ...page, url: brainPageUrl(brain.slug, page.path) });
});

// PUT /v2/brains/:slug/page { path, markdown } — the page's next version.
const writePage = wrap('PUT /v2/brains/:slug/page', async (req, res, supabase) => {
  const brain = await loadBrain(supabase, req, res);
  if (!brain) return;
  const out = await writeBrainPageAsAgent(supabase, req.workspaceId, brain, {
    path: req.body?.path, markdown: req.body?.markdown, authorUserId: req.memberUserId ?? req.internalUserId ?? null,
    principal: principalFromReq(req),
  }, await viewerCtx(supabase, req));
  if (out.error) return res.status(400).json(out);
  return res.status(201).json(out);
});


brainsV2Router.get('/:slug', readIndex);
brainsV2Router.get('/:slug/search', search);
brainsV2Router.get('/:slug/page', readPage);
brainsV2Router.put('/:slug/page', requireAction('write_brain.use'), writePage);

// /v2/brain — the GTM brain without naming it. The same four handlers: with no :slug in the path,
// loadBrain falls back to 'gtm'. /v2/brains/:slug keeps working for every brain.
export const brainV2Router = Router();
brainV2Router.get('/', allowQueryParams([]), readIndex);
brainV2Router.get('/search', allowQueryParams(['q']), search);
brainV2Router.get('/page', allowQueryParams(['path']), readPage);
brainV2Router.put('/page', allowQueryParams([]), requireAction('write_brain.use'), writePage);
