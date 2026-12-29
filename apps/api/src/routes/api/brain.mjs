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
//   POST   /learn                    member: check customer memory for suggested updates now (PR 3)
//
// The brain is company wide: every member reads it, except each member's own instructions
// (brain/people/<name>.md), which only they read. It holds no account's private words: what goes in
// comes from shared, buyer-side evidence (the update loop) or from what a person or agent wrote.

import { Router } from 'express';
import { getSupabaseClient, gtmBrain } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { readerFactRule } from './memoryTopics.mjs';
import { brainRights, brainWriters, sendBrainError, proposalOut, brainOverview, fileView, fileRow, suggestChange, learnNow, tidyNow, accountChanges, resolveBrainCtx } from '../../lib/gtmBrain.mjs';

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
      const brainRef = req.query.brain ?? req.body?.brain ?? null;
      s.brain = await resolveBrainCtx(supabase, s.ws, brainRef);
      await fn(req, res, supabase, s);
    } catch (err) { if (!res.headersSent) sendBrainError(res, err, label); }
  }];

  router.get('/', ...handle('GET /api/brain', async (req, res, supabase, s) => {
    res.json({ ...(await brainOverview(supabase, s.ws, s.viewer, s.brain)), rights: s.rights });
  }));

  router.get('/files', ...handle('GET /api/brain/files', async (req, res, supabase, s) => {
    const folder = gtmBrain.folderOf(req.query.folder)?.key ?? null;
    if (req.query.folder && !folder) return res.status(404).json({ error: 'unknown_folder' });
    res.json({ files: (await gtmBrain.listFiles(supabase, s.ws, s.viewer, { folder, ...s.brain })).map(fileRow) });
  }));

  router.get('/file', ...handle('GET /api/brain/file', async (req, res, supabase, s) => {
    const ref = req.query.id && UUID.test(String(req.query.id)) ? String(req.query.id) : req.query.path ? String(req.query.path) : null;
    if (!ref) return res.status(400).json({ error: 'path_required' });
    const file = await fileView(supabase, s.ws, ref, s.viewer, s.brain);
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
    const existing = personal ? null : await gtmBrain.getFile(supabase, s.ws, path, s.viewer, { versions: false, ...s.brain });
    const gate = await gtmBrain.requiresProposalForWrite(supabase, s.ws, {
      path,
      row: existing,
      nextText: b.text,
      actor: s.actor,
      origin: 'person',
    });
    if (gate.required) {
      if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
      const defaultReason = path === gtmBrain.GOVERNANCE_PATH ? 'Updated approval policy' : 'Edited shared Brain file';
      const r = await suggestChange(supabase, s.ws, { path, replace: b.text, title: b.title ?? null, reason: b.reason ?? defaultReason }, s.actor, s.brain);
      return res.status(202).json({ proposal: proposalOut(r.proposal ?? null), merged: !!r.merged, routed_to_proposal: true, reason: gate.reason, skipped: r.skipped ?? null });
    }
    if (s.rights.write || personal || gate.reason === 'skill_owner_within_scope') {
      const approval = gate.reason === 'skill_owner_within_scope'
        ? {
            author: { user_id: s.actor.userId, kind: s.actor.kind },
            reviewers: [{ user_id: s.actor.userId, kind: s.actor.kind, approved_at: new Date().toISOString(), revision: gtmBrain.revisionOf(b.text), reason: b.note ? String(b.note).slice(0, 200) : 'Skill owner update within scope' }],
            reviewer_id: s.actor.userId,
            approved_at: new Date().toISOString(),
            reason: b.note ? String(b.note).slice(0, 200) : 'Skill owner update within scope',
            revision: gtmBrain.revisionOf(b.text),
            rule: 'skill_owner_update',
            mode: 'owner_within_scope',
            owner_exception: true,
          }
        : null;
      const editSessionId = typeof b.edit_session_id === 'string' && b.edit_session_id.trim() ? b.edit_session_id.trim().slice(0, 80) : null;
      const row = await gtmBrain.writeFile(supabase, s.ws, { path, text: b.text, title: b.title ?? null }, s.actor, { writers: brainWriters(supabase, s.ws), note: b.note ? String(b.note).slice(0, 200) : 'Edited', approval, editSessionId, ...s.brain });
      return res.json({ file: await fileView(supabase, s.ws, row.id, s.viewer, s.brain) });
    }
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    const r = await suggestChange(supabase, s.ws, { path, replace: b.text, title: b.title ?? null }, s.actor, s.brain);
    res.status(202).json({ proposal: proposalOut(r.proposal ?? null), merged: !!r.merged, routed_to_proposal: true, skipped: r.skipped ?? null });
  }));

  router.post('/file/move', ...handle('POST /api/brain/file/move', async (req, res, supabase, s) => {
    if (!s.rights.write) return res.status(403).json({ error: 'admin_required' });
    res.json(await gtmBrain.renameFile(supabase, s.ws, req.body?.from, req.body?.to, s.actor, { writers: brainWriters(supabase, s.ws), ...s.brain }));
  }));

  router.delete('/file', ...handle('DELETE /api/brain/file', async (req, res, supabase, s) => {
    if (!s.rights.write) return res.status(403).json({ error: 'admin_required' });
    const path = String(req.query.path ?? '');
    try {
      const row = await gtmBrain.archiveFile(supabase, s.ws, path, s.actor, { writers: brainWriters(supabase, s.ws), ...s.brain });
      return res.json({ file: fileRow(gtmBrain.fileOf(row)) });
    } catch (err) {
      if (err?.code === 'proposal_required') {
        const r = await gtmBrain.proposeArchive(supabase, s.ws, { paths: [path], reason: 'Archived from Brain' }, s.actor);
        return res.status(202).json({ proposal: proposalOut(r.proposal ?? null), routed_to_proposal: true, skipped: r.skipped ?? null });
      }
      throw err;
    }
  }));

  // Bring an archived file back (GET-1744): from the changelog or the file itself. Admins, like archiving.
  router.post('/file/restore', ...handle('POST /api/brain/file/restore', async (req, res, supabase, s) => {
    if (!s.rights.write) return res.status(403).json({ error: 'admin_required' });
    const row = await gtmBrain.restoreFile(supabase, s.ws, String(req.body?.path ?? ''), s.actor, { writers: brainWriters(supabase, s.ws), ...s.brain });
    res.json({ file: fileRow(gtmBrain.fileOf(row)) });
  }));

  router.post('/proposals/:id/reassign', ...handle('POST /api/brain/proposals/:id/reassign', async (req, res, supabase, s) => {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
    if (!s.rights.decide) return res.status(403).json({ error: 'read_only' });
    const targetBrain = String(req.body?.brain ?? req.body?.brain_id ?? '').trim();
    if (!targetBrain) return res.status(400).json({ error: 'brain_required' });
    const r = await gtmBrain.reassignProposalBrain(supabase, s.ws, req.params.id, targetBrain);
    res.json({ proposal: proposalOut(r.proposal), brain: r.brain, unchanged: !!r.unchanged });
  }));

  router.post('/proposals/:id/:decision(accept|dismiss)', ...handle('POST /api/brain/proposals/:id', async (req, res, supabase, s) => {
    if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
    if (!s.rights.decide) return res.status(403).json({ error: 'read_only' });
    const r = await gtmBrain.decideProposal(supabase, s.ws, req.params.id, req.params.decision, s.actor, {
      writers: brainWriters(supabase, s.ws),
      edits: req.body?.edits ?? null,
      reason: req.body?.reason ?? null,
      expectedRevision: req.body?.expected_revision ?? null,
    });
    res.json({
      proposal: proposalOut(r.proposal),
      file: r.file ? fileRow(r.file) : null,
      ...(r.pending_review ? {
        pending_review: true,
        revision_changed: !!r.revision_changed,
        approvals_count: r.approvals_count,
        approvals_required: r.approvals_required,
      } : {}),
    });
  }));

  async function policyPayload(supabase, ws, s) {
    const [state, reviewers, openGovernance] = await Promise.all([
      gtmBrain.loadApprovalPolicyState(supabase, ws),
      gtmBrain.eligibleReviewers(supabase, ws),
      gtmBrain.listProposals(supabase, ws, { path: gtmBrain.GOVERNANCE_PATH, limit: 1 }).catch(() => []),
    ]);
    const pendingRaw = openGovernance[0] ?? null;
    let pendingProposal = pendingRaw ? proposalOut(pendingRaw) : null;
    if (pendingProposal) {
      const authorId = pendingProposal.created_by ?? null;
      let authorName = null;
      if (authorId) {
        const u = await supabase.from('users').select('name, email').eq('id', authorId).maybeSingle().then((r) => r?.data ?? null, () => null);
        authorName = u?.name || u?.email || null;
      }
      pendingProposal = {
        ...pendingProposal,
        author_name: authorName,
        overdue: gtmBrain.isProposalOverdue(pendingProposal, state.policy),
      };
    }
    return {
      policy: state.policy,
      defaults: gtmBrain.DEFAULT_APPROVAL_POLICY,
      rules_meta: gtmBrain.APPROVAL_RULES_META,
      approval_modes: gtmBrain.APPROVAL_MODES,
      dispute_handlings: gtmBrain.DISPUTE_HANDLINGS,
      source_path: gtmBrain.GOVERNANCE_PATH,
      has_custom_file: state.hasFile,
      pending_proposal: pendingProposal,
      can_propose: s.rights.propose,
      can_decide: s.rights.decide,
      current_user_id: s.actor.userId,
      reviewer_count: reviewers.length,
    };
  }

  // Approval policy (GET-1966): every member reads the enforced rules; authorized members propose changes through review.
  router.get('/policy', ...handle('GET /api/brain/policy', async (_req, res, supabase, s) => {
    res.json(await policyPayload(supabase, s.ws, s));
  }));

  router.post('/policy/propose', ...handle('POST /api/brain/policy/propose', async (req, res, supabase, s) => {
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    const patch = req.body?.policy && typeof req.body.policy === 'object' ? req.body.policy : (req.body ?? {});
    const reason = req.body?.reason ? String(req.body.reason).slice(0, 400) : 'Updated approval policy in Settings';
    const r = await gtmBrain.proposeApprovalPolicy(supabase, s.ws, patch, s.actor, { reason });
    const payload = await policyPayload(supabase, s.ws, s);
    res.status(202).json({
      proposal: proposalOut(r.proposal ?? null),
      skipped: r.skipped ?? null,
      ...payload,
    });
  }));

  // Workspace Brain skills (GET-1968, GET-1969): every member sees shared skills of this workspace; personal skills stay private.
  router.get('/skills', ...handle('GET /api/brain/skills', async (_req, res, supabase, s) => {
    const [skills, memberRows] = await Promise.all([
      gtmBrain.listBrainSkills(supabase, s.ws, s.viewer),
      supabase.from('workspace_members').select('user_id, role').eq('workspace_id', s.ws).limit(500).then((r) => r?.data ?? [], () => []),
    ]);
    const ids = [...new Set(memberRows.map((m) => m.user_id).filter(Boolean))];
    const users = ids.length
      ? await supabase.from('users').select('id, name, email').in('id', ids).then((r) => r?.data ?? [], () => [])
      : [];
    const byId = new Map(users.map((u) => [u.id, u]));
    const members = memberRows.map((m) => ({
      user_id: m.user_id,
      role: m.role,
      name: byId.get(m.user_id)?.name || byId.get(m.user_id)?.email || m.user_id,
    }));
    res.json({ skills, members, rights: s.rights, current_user_id: s.actor.userId });
  }));

  router.post('/skills', ...handle('POST /api/brain/skills', async (req, res, supabase, s) => {
    if (!s.rights.propose) return res.status(403).json({ error: 'read_only' });
    const b = req.body ?? {};
    const title = String(b.title ?? '').trim();
    if (!title) return res.status(400).json({ error: 'title_required' });
    const skillSlug = gtmBrain.slug(b.slug || title);
    if (!skillSlug) return res.status(400).json({ error: 'invalid_title' });
    const path = `brain/skills/${skillSlug}.md`;
    const visibility = b.visibility === 'personal' ? 'personal' : 'workspace';
    const text = gtmBrain.renderSkillFile({
      title,
      owner: b.owner ?? (visibility === 'personal' ? s.actor.userId : null),
      scope: b.scope || skillSlug,
      version: b.version || '1.0',
      visibility,
      inputs: b.inputs ?? [],
      outputs: b.outputs ?? [],
      acceptance_criteria: b.acceptance_criteria ?? [],
      examples: b.examples ?? [],
      body: b.body ?? '',
    });
    if (visibility === 'personal') {
      if (skillSlug === 'brand-verification') {
        return res.status(409).json({ error: 'reserved_skill_path', detail: 'brand-verification is a joint-governance workspace skill.' });
      }
      const { data: existing, error: exErr } = await supabase
        .from('workspace_context_files')
        .select('id, visibility, created_by')
        .eq('workspace_id', s.ws)
        .eq('path', path)
        .maybeSingle();
      if (exErr) throw exErr;
      if (existing && (existing.visibility !== 'boxes' || existing.created_by !== s.actor.userId)) {
        return res.status(409).json({ error: 'path_taken', detail: 'A shared skill already exists at this path.' });
      }
      const row = await gtmBrain.writeFile(supabase, s.ws, { path, text, title }, s.actor, { writers: brainWriters(supabase, s.ws), note: 'Created personal skill', visibility: 'boxes' });
      return res.status(201).json({ skill: gtmBrain.parseSkillFile(row), file: fileRow(gtmBrain.fileOf(row)) });
    }
    const r = await suggestChange(supabase, s.ws, { path, replace: text, title, reason: b.reason || `New workspace skill: ${title}` }, s.actor);
    return res.status(202).json({ proposal: proposalOut(r.proposal ?? null), skipped: r.skipped ?? null });
  }));

  router.delete('/skills', ...handle('DELETE /api/brain/skills', async (req, res, supabase, s) => {
    const path = gtmBrain.normPath(String(req.query.path ?? req.body?.path ?? ''));
    if (!path || !path.startsWith('brain/skills/') || !path.endsWith('.md')) {
      return res.status(400).json({ error: 'invalid_skill_path' });
    }
    const { data: existing, error: exErr } = await supabase
      .from('workspace_context_files')
      .select('id, path, visibility, created_by')
      .eq('workspace_id', s.ws)
      .eq('path', path)
      .maybeSingle();
    if (exErr) throw exErr;
    if (!existing) return res.status(404).json({ error: 'not_found' });

    const isPersonalOwner = existing.visibility === 'boxes' && existing.created_by === s.actor.userId;
    if (!isPersonalOwner && !s.rights.write) {
      return res.status(403).json({ error: 'admin_required' });
    }
    if (isPersonalOwner) {
      const { error: delErr } = await supabase
        .from('workspace_context_files')
        .delete()
        .eq('id', existing.id)
        .eq('workspace_id', s.ws);
      if (delErr) throw delErr;
      return res.json({ deleted: true, path });
    }
    try {
      const row = await gtmBrain.archiveFile(supabase, s.ws, path, s.actor, { writers: brainWriters(supabase, s.ws), note: 'Deleted skill' });
      return res.json({ deleted: true, path, file: fileRow(gtmBrain.fileOf(row)) });
    } catch (err) {
      if (err?.code === 'proposal_required') {
        const r = await gtmBrain.proposeArchive(supabase, s.ws, { paths: [path], reason: 'Deleted skill from Brain Skills' }, s.actor);
        return res.status(202).json({ proposal: proposalOut(r.proposal ?? null), routed_to_proposal: true, skipped: r.skipped ?? null });
      }
      throw err;
    }
  }));

  // Brand verification check (GET-1970): read-only check of a draft against BRAND.md, VOICE.md, and VALUE-PROP.md.
  router.post('/brand-check', ...handle('POST /api/brain/brand-check', async (req, res, supabase, s) => {
    const b = req.body ?? {};
    const result = await gtmBrain.runBrandVerification(supabase, s.ws, {
      draft: b.draft ?? b.text ?? '',
      assetType: b.asset_type ?? b.assetType ?? 'general',
      audience: b.audience ?? '',
    });
    res.json(result);
  }));

  router.get('/search', ...handle('GET /api/brain/search', async (req, res, supabase, s) => {
    const results = await gtmBrain.searchFiles(supabase, s.ws, String(req.query.q ?? ''), s.viewer, s.brain);
    res.json({ results: results.map(fileRow) });
  }));

  router.get('/recent', ...handle('GET /api/brain/recent', async (req, res, supabase, s) => {
    res.json({ recent: await gtmBrain.recentChanges(supabase, s.ws, s.viewer, { limit: Math.min(100, Number(req.query.limit) || 30), ...s.brain }) });
  }));

  router.get('/changelog', ...handle('GET /api/brain/changelog', async (req, res, supabase, s) => {
    const limit = Math.max(1, Math.min(500, Number(req.query.limit) || 100));
    const changes = await gtmBrain.brainChangelog(supabase, s.ws, s.viewer, { limit, ...s.brain });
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

  return router;
}
