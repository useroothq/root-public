// /api/brain — the GTM Brain page (GET-1400; markdown files since GET-1410). Session auth,
// ?workspaceId= (or in the body).
//
//   GET    /                         { files, folders, links, root, personal, proposals, proposed, recent, rights }   the panel and the overview
//   GET    /files?folder=            { files }
//   GET    /file?path= | ?id=        { file }   with links, backlinks, versions and its open suggestion
//   PUT    /file                     { path, text, title? }   admin (or your own instructions): a version; member: a suggestion
//   POST   /file/move                { from, to }             admin: the path changes, every link to it is rewritten
//   DELETE /file?path=               admin: archived (its versions stay)
//   POST   /file/restore             { path }   admin: an archived file back in the brain (GET-1744)
//   POST   /proposals/:id/accept     { edits?: { text } }     member
//   POST   /proposals/:id/dismiss    member
//   GET    /search?q=                { results }
//   GET    /recent                   { recent }   the latest changes
//   GET    /changelog?limit=         { changes }  the Changelog page (GET-1423): every change, with what it changed
//   GET    /setup                    { run, steps, website, company, ai_source, web_search }   the research setup (PR 2)
//   POST   /setup                    { links? } member: start the server's research run (or hand back the open one);
//                                     `links`: pages the company already wrote (GET-1518), read first
//   POST   /learn                    member: check customer memory for suggested updates now (PR 3)
//   POST   /setup/steps/:id          { status: done | skipped }   member
//
// The brain is company wide: every member reads it, except each member's own instructions
// (brain/people/<name>.md), which only they read. It holds no account's private words: what goes in
// comes from shared, buyer-side evidence (the update loop) or from what a person or agent wrote.

import { Router } from 'express';
import { getSupabaseClient, gtmBrain } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { readerFactRule } from './memoryTopics.mjs';
import { readRepoSource } from '../../lib/repoSource.mjs';
import { brainRights, brainWriters, sendBrainError, proposalOut, brainOverview, fileView, fileRow, suggestChange, setupState, kickSetupRun, learnNow, tidyNow, accountChanges } from '../../lib/gtmBrain.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The caller's seat in the workspace, or an answer already sent. */
async function seat(db, req, res) {
  const ws = String(req.query.workspaceId ?? req.body?.workspaceId ?? '');
  if (!UUID.test(ws)) { res.status(400).json({ error: 'workspaceId_required' }); return null; }
  if (!req.internalUserId) { res.status(403).json({ error: 'not_a_member' }); return null; }
  const { data, error } = await db.from('workspace_members').select('role').eq('workspace_id', ws).eq('user_id', req.internalUserId).maybeSingle();
  if (error || !data) { res.status(403).json({ error: 'not_a_member' }); return null; }
  return { ws, rights: brainRights(data.role), actor: { userId: req.internalUserId, kind: 'person' }, viewer: { userId: req.internalUserId } };
}

export function brainRouter({ db = getSupabaseClient, auth = verifySupabaseAuth } = {}) {
  const router = Router();
  const handle = (label, fn) => [auth, async (req, res) => {
    const supabase = db();
    try {
      const s = await seat(supabase, req, res);
      if (!s) return;
      await fn(req, res, supabase, s);
    } catch (err) { if (!res.headersSent) sendBrainError(res, err, label); }
  }];

  router.get('/', ...handle('GET /api/brain', async (req, res, supabase, s) => {
    res.json({ ...(await brainOverview(supabase, s.ws, s.viewer)), rights: s.rights });
  }));

  router.get('/files', ...handle('GET /api/brain/files', async (req, res, supabase, s) => {
    const folder = gtmBrain.folderOf(req.query.folder)?.key ?? null;
    if (req.query.folder && !folder) return res.status(404).json({ error: 'unknown_folder' });
    res.json({ files: (await gtmBrain.listFiles(supabase, s.ws, s.viewer, { folder })).map(fileRow) });
  }));

  router.get('/file', ...handle('GET /api/brain/file', async (req, res, supabase, s) => {
    const ref = req.query.id && UUID.test(String(req.query.id)) ? String(req.query.id) : req.query.path ? String(req.query.path) : null;
    if (!ref) return res.status(400).json({ error: 'path_required' });
    const file = await fileView(supabase, s.ws, ref, s.viewer);
    return file ? res.json({ file, rights: s.rights }) : res.status(404).json({ error: 'not_found' });
  }));

  router.put('/file', ...handle('PUT /api/brain/file', async (req, res, supabase, s) => {
    const b = req.body ?? {};
    const path = gtmBrain.normPath(b.path);
    if (!path || typeof b.text !== 'string') return res.status(400).json({ error: 'path_and_text_required' });
    // Your own instructions are yours to write; another member's do not exist for you.
    const personal = gtmBrain.isPersonalPath(path);
    if (personal) {
      const mine = await gtmBrain.personalFile(supabase, s.ws, s.actor.userId);
      if (mine?.path !== path) return res.status(404).json({ error: 'not_found' });
    }
    if (s.rights.write || personal) {
      const row = await gtmBrain.writeFile(supabase, s.ws, { path, text: b.text, title: b.title ?? null }, s.actor, { writers: brainWriters(supabase, s.ws), note: b.note ? String(b.note).slice(0, 200) : 'Edited' });
      return res.json({ file: await fileView(supabase, s.ws, row.id, s.viewer) });
    }
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    const r = await suggestChange(supabase, s.ws, { path, replace: b.text, title: b.title ?? null }, s.actor);
    res.status(202).json({ proposal: proposalOut(r.proposal ?? null), skipped: r.skipped ?? null });
  }));

  router.post('/file/move', ...handle('POST /api/brain/file/move', async (req, res, supabase, s) => {
    if (!s.rights.write) return res.status(403).json({ error: 'admin_required' });
    res.json(await gtmBrain.renameFile(supabase, s.ws, req.body?.from, req.body?.to, s.actor, { writers: brainWriters(supabase, s.ws) }));
  }));

  router.delete('/file', ...handle('DELETE /api/brain/file', async (req, res, supabase, s) => {
    if (!s.rights.write) return res.status(403).json({ error: 'admin_required' });
    const row = await gtmBrain.archiveFile(supabase, s.ws, String(req.query.path ?? ''), s.actor, { writers: brainWriters(supabase, s.ws) });
    res.json({ file: fileRow(gtmBrain.fileOf(row)) });
  }));

  // Bring an archived file back (GET-1744): from the changelog or the file itself. Admins, like archiving.
  router.post('/file/restore', ...handle('POST /api/brain/file/restore', async (req, res, supabase, s) => {
    if (!s.rights.write) return res.status(403).json({ error: 'admin_required' });
    const row = await gtmBrain.restoreFile(supabase, s.ws, String(req.body?.path ?? ''), s.actor, { writers: brainWriters(supabase, s.ws) });
    res.json({ file: fileRow(gtmBrain.fileOf(row)) });
  }));

  router.post('/proposals/:id/:decision(accept|dismiss)', ...handle('POST /api/brain/proposals/:id', async (req, res, supabase, s) => {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
    if (!s.rights.decide) return res.status(403).json({ error: 'read_only' });
    const r = await gtmBrain.decideProposal(supabase, s.ws, req.params.id, req.params.decision, s.actor, { writers: brainWriters(supabase, s.ws), edits: req.body?.edits ?? null });
    res.json({ proposal: proposalOut(r.proposal), file: r.file ? fileRow(r.file) : null });
  }));

  router.get('/search', ...handle('GET /api/brain/search', async (req, res, supabase, s) => {
    const results = await gtmBrain.searchFiles(supabase, s.ws, String(req.query.q ?? ''), s.viewer);
    res.json({ results: results.map(fileRow) });
  }));

  router.get('/recent', ...handle('GET /api/brain/recent', async (req, res, supabase, s) => {
    res.json({ recent: await gtmBrain.recentChanges(supabase, s.ws, s.viewer, { limit: Math.min(100, Number(req.query.limit) || 30) }) });
  }));

  router.get('/changelog', ...handle('GET /api/brain/changelog', async (req, res, supabase, s) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 100));
    const changes = await gtmBrain.brainChangelog(supabase, s.ws, s.viewer, { limit });
    // Account updates beside the brain's files (GET-1467), over the same stretch of time.
    const since = changes.length >= limit ? changes.at(-1)?.created_at ?? null : null;
    // Facts by the reader's own rule, the one the record pages use; none at all if it can't be built.
    const factRule = await readerFactRule({ db: supabase, ws: s.ws }, req).catch(() => null);
    const accounts = await accountChanges(supabase, s.ws, s.viewer, { since, limit, factRule }).catch(() => []);
    const all = [...changes.map((c) => ({ kind: 'file', ...c })), ...accounts]
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, limit);
    res.json({ changes: all });
  }));

  router.post('/learn', ...handle('POST /api/brain/learn', async (req, res, supabase, s) => {
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    const r = await learnNow(supabase, s.ws);
    res.json({ ...r, ...(await brainOverview(supabase, s.ws, s.viewer)) });
  }));

  // Tidy up (GET-1429): files that are the same thing, grouped by meaning, each group a suggested merge.
  router.post('/tidy', ...handle('POST /api/brain/tidy', async (req, res, supabase, s) => {
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    const folder = gtmBrain.folderOf(req.body?.folder)?.key ?? null;
    const tidy = await tidyNow(supabase, s.ws, s.actor, { folder, preview: !!req.body?.preview });
    res.json({ tidy, suggested: tidy.suggested, ...(await brainOverview(supabase, s.ws, s.viewer)) });
  }));

  router.get('/setup', ...handle('GET /api/brain/setup', async (req, res, supabase, s) => {
    res.json({ ...(await setupState(supabase, s.ws)), rights: s.rights });
  }));

  router.post('/setup', ...handle('POST /api/brain/setup', async (req, res, supabase, s) => {
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    // The research always runs on our models (OpenRouter, plus Exa for web search), never on the
    // person's own Claude or Codex: the runner is for reading history later, not for onboarding.
    // Links pasted at "Create your Brain" (GET-1518): kept on the run, cleaned (http(s), no private address, five at most).
    const links = Array.isArray(req.body?.links) ? req.body.links.slice(0, 20).map(String) : null;
    // A repo handed over there (GET-1543) is read now, once, with its token, and only what was read is
    // kept on the run. Never the sync connection: nothing goes to that repo. A repo that cannot be read
    // starts the research without it rather than not at all.
    const r = req.body?.repo;
    const repo = r && typeof r === 'object' && r.repo
      ? await readRepoSource(r.token, { repo: r.repo, branch: r.branch ?? null, paths: r.paths ?? null }).catch((e) => { console.warn('[brain-setup] repo not read:', e?.message ?? e); return null; })
      : null;
    const sources = links?.length || repo?.docs?.length ? { links: links ?? [], ...(repo?.docs?.length ? { repo } : {}) } : null;
    const run = await gtmBrain.startRun(supabase, s.ws, { userId: s.actor.userId, mode: 'server', aiSource: 'credits', ...(sources ? { sources } : {}) });
    // Start it now, not at the worker's next pass (GET-1508). Not awaited: the screen never waits on it.
    kickSetupRun(run?.id);
    res.status(202).json({ ...(await setupState(supabase, s.ws)), rights: s.rights });
  }));

  // Connect at "Create your Brain" (GET-1543): check the repo and token can be read and say what would
  // be read, without keeping anything. The research reads it for real when it starts.
  router.post('/setup/repo', ...handle('POST /api/brain/setup/repo', async (req, res, supabase, s) => {
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    try {
      const r = await readRepoSource(req.body?.token, { repo: req.body?.repo, branch: req.body?.branch ?? null, paths: req.body?.paths ?? null });
      res.json({ repo: r.name, branch: r.branch, paths: r.paths, files: r.docs.map(d => d.path), found: r.found });
    } catch (e) { res.status(e?.status ?? 400).json({ error: e?.message ?? 'Could not read the repo.' }); }
  }));

  router.post('/setup/steps/:id', ...handle('POST /api/brain/setup/steps/:id', async (req, res, supabase, s) => {
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    const status = ['done', 'skipped', 'pending'].includes(req.body?.status) ? req.body.status : null;
    if (!status) return res.status(400).json({ error: 'invalid_status' });
    const run = await gtmBrain.latestRun(supabase, s.ws);
    if (!run) return res.status(404).json({ error: 'no_run' });
    await gtmBrain.markStep(supabase, s.ws, run.id, req.params.id, { status, note: status === 'skipped' ? 'Skipped' : null });
    res.json(await setupState(supabase, s.ws));
  }));

  return router;
}
