// /v2/gtm-brain — the GTM Brain for agents (GET-1400; markdown files since GET-1410): the MCP `brain`
// tool's door. Key auth. (/v2/brain and /v2/brains are the old page brain's, and stay as they are.)
//
//   GET  /v2/gtm-brain                     { root, brain_md, personal, personal_md, files, folders, text }   read BRAIN.md first
//   GET  /v2/gtm-brain/files?folder=       { files }
//   GET  /v2/gtm-brain/file?path=          { file }   text, links, backlinks, versions, its open suggestion
//   GET  /v2/gtm-brain/domain/:id          { domain, paths, memory, nodes, summary, text }   one read per RevOps domain (GET-1923)
//   GET  /v2/gtm-brain/node?id=            { node }   read one RevOps method node by id (GET-1922)
//   GET  /v2/gtm-brain/search?q=           { results }
//   GET  /v2/gtm-brain/proposals?folder=&path=   { proposals }   each with its diff
//   POST /v2/gtm-brain/proposals           { path? | section+title, item_id?, body?, replace?, fields?, links?, evidence, reason?, step? }  brain.propose
//                                          with `step` (setup research): written into the file, { applied, created, file } (GET-1425)
//                                          with `kind: "archive"` { paths[], reason }: suggest taking files out of the brain (GET-1744),
//                                          -> { proposal, left_out } | { skipped, left_out }; accepting archives them (kept, restorable in the app)
//   POST /v2/gtm-brain/proposals/:id/accept|dismiss   { edits?: { text } }                                brain.decide
//   PUT  /v2/gtm-brain/file                { path, text, note? }   brain.write (an agent writes its person's own instructions too)
//   POST /v2/gtm-brain/file/move           { from, to }   brain.write: every link to it is rewritten
//   PUT  /v2/gtm-brain/items               { section+title | item_id, body?, fields?, evidence? }   brain.write (the change as a version)
//   POST /v2/gtm-brain/setup               { website?, name? } -> { run_id, steps, text }   the research plan for the user's own agent (PR 2); website/name set by an admin (GET-1675)
//   POST /v2/gtm-brain/setup/steps/:id     { status: done | skipped }                                    brain.propose
//   POST /v2/gtm-brain/tidy                { folder?, preview? } -> { folders: [{ folder, groups }], related, suggested }   near-duplicates as suggested merges (GET-1429)   brain.propose
//   POST /v2/gtm-brain/learn               { proposed, merged, skipped, by }   customer memory -> suggested updates now (PR 3)   brain.propose
//
// A proposal from an agent needs evidence: at least one quote with its source label, a source URL, an
// account or a count. Quotes are cut to about 25 words (the quote rule): the brain is read by the whole team.
// Each member's own instructions (brain/people/<name>.md) are read only for that member's key.

import { Router } from 'express';
import { getSupabaseClient, gtmBrain, principalFromReq, can, REVOPS_DOMAIN_IDS, getKnowledgeNode } from '@useroothq/core';
import { requireAction } from '../../lib/v2Query.mjs';
import { brainWriters, sendBrainError, proposalOut, fileView, fileRow, agentSetupPlan, setupConfirmGate, learnNow, agentWriteToMatch, tidyNow, resolveBrainCtx } from '../../lib/gtmBrain.mjs';
import { normalizeWebsite, setWorkspaceIdentity } from '../../lib/workspaceIdentity.mjs';
import { reportFile } from '../../lib/brainReports.mjs';

export const gtmBrainV2Router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const actorOf = (req) => ({ userId: principalFromReq(req).userId ?? null, kind: 'agent' });
const viewerOf = (req) => ({ userId: principalFromReq(req).userId ?? null });
const wrap = (label, fn) => async (req, res) => {
  try { return await fn(req, res, getSupabaseClient()); }
  catch (err) { if (!res.headersSent) sendBrainError(res, err, label); }
};
const brainParam = (req) => req.query?.brain ?? req.body?.brain ?? null;

gtmBrainV2Router.get('/brains', wrap('GET /v2/gtm-brain/brains', async (req, res, supabase) => {
  const brains = await gtmBrain.listWorkspaceBrains(supabase, req.workspaceId);
  res.json({ brains });
}));

gtmBrainV2Router.post('/brains', requireAction('brain.write'), wrap('POST /v2/gtm-brain/brains', async (req, res, supabase) => {
  const b = req.body ?? {};
  const brain = await gtmBrain.createWorkspaceBrain(supabase, req.workspaceId, {
    name: b.name,
    slug: b.slug ?? null,
    kind: b.kind ?? 'product',
    github_repo: b.github_repo ?? null,
    scope_summary: b.scope_summary ?? '',
    share_icp: Boolean(b.share_icp),
    charter: b.charter ?? '',
    createdBy: actorOf(req).userId,
  });
  res.status(201).json({ brain });
}));

gtmBrainV2Router.patch('/brains/:slug', requireAction('brain.write'), wrap('PATCH /v2/gtm-brain/brains/:slug', async (req, res, supabase) => {
  const b = req.body ?? {};
  const brain = await gtmBrain.updateWorkspaceBrain(supabase, req.workspaceId, req.params.slug, {
    ...(b.name !== undefined ? { name: b.name } : {}),
    ...(b.kind !== undefined ? { kind: b.kind } : {}),
    ...(b.scope_summary !== undefined ? { scope_summary: b.scope_summary } : {}),
    ...(b.charter !== undefined ? { charter: b.charter } : {}),
    ...(b.github_repo !== undefined ? { github_repo: b.github_repo } : {}),
  });
  res.json({ brain });
}));

gtmBrainV2Router.delete('/brains/:slug', requireAction('brain.write'), wrap('DELETE /v2/gtm-brain/brains/:slug', async (req, res, supabase) => {
  const result = await gtmBrain.deleteWorkspaceBrain(supabase, req.workspaceId, req.params.slug);
  res.json(result);
}));

gtmBrainV2Router.get('/', wrap('GET /v2/gtm-brain', async (req, res, supabase) => {
  const viewer = viewerOf(req);
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  await gtmBrain.prepareBrain(supabase, req.workspaceId, { writers: brainWriters(supabase, req.workspaceId), ...bCtx });
  const [root, personal, { files, folders }, text, brains] = await Promise.all([
    gtmBrain.getFile(supabase, req.workspaceId, gtmBrain.BRAIN_PATH, viewer, { versions: false, ...bCtx }),
    viewer.userId ? gtmBrain.personalFile(supabase, req.workspaceId, viewer.userId).catch(() => null) : null,
    gtmBrain.listTree(supabase, req.workspaceId, viewer, bCtx),
    gtmBrain.brainDigest(supabase, req.workspaceId, viewer, bCtx),
    gtmBrain.listWorkspaceBrains(supabase, req.workspaceId).catch(() => []),
  ]);
  res.json({
    brain: bCtx.brain,
    brains,
    root: gtmBrain.BRAIN_PATH, brain_md: root?.body ?? null, personal: personal?.path ?? null, personal_md: personal?.body ?? null, files, folders, text,
  });
}));

gtmBrainV2Router.get('/files', wrap('GET /v2/gtm-brain/files', async (req, res, supabase) => {
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  const folder = gtmBrain.folderOf(req.query.folder)?.key ?? null;
  res.json({ brain: bCtx.brain, files: (await gtmBrain.listFiles(supabase, req.workspaceId, viewerOf(req), { folder, ...bCtx })).map(fileRow) });
}));

gtmBrainV2Router.get('/file', wrap('GET /v2/gtm-brain/file', async (req, res, supabase) => {
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  const ref = req.query.id && UUID.test(String(req.query.id)) ? String(req.query.id) : req.query.path ? String(req.query.path) : null;
  if (!ref) return res.status(400).json({ error: 'path_required' });
  const file = await fileView(supabase, req.workspaceId, ref, viewerOf(req), bCtx);
  return file ? res.json({ brain: bCtx.brain, file }) : res.status(404).json({ error: 'not_found' });
}));

/** One-read-per-domain handler (GET-1923), transport-free so it can be tested without a database. */
export async function readDomainView(supabase, workspaceId, domainId, { read = gtmBrain.readDomainMemory } = {}) {
  const data = await read(supabase, workspaceId, domainId);
  if (!data) return { status: 400, body: { error: 'unknown_domain', valid: [...REVOPS_DOMAIN_IDS] } };
  return { status: 200, body: data };
}

gtmBrainV2Router.get('/domain/:id', wrap('GET /v2/gtm-brain/domain/:id', async (req, res, supabase) => {
  const { status, body } = await readDomainView(supabase, req.workspaceId, req.params.id);
  return res.status(status).json(body);
}));

/** One RevOps method node read (GET-1922), transport-free so it can be tested without a server. */
export function readNodeView(nodeId, { getNode = getKnowledgeNode } = {}) {
  const id = String(nodeId ?? '').trim();
  if (!id) return { status: 400, body: { error: 'id_required' } };
  const node = getNode(id);
  if (!node) return { status: 404, body: { error: 'node_not_found', id } };
  return { status: 200, body: { node } };
}

gtmBrainV2Router.get('/node', wrap('GET /v2/gtm-brain/node', async (req, res) => {
  const { status, body } = readNodeView(req.query.id);
  return res.status(status).json(body);
}));

gtmBrainV2Router.get('/search', wrap('GET /v2/gtm-brain/search', async (req, res, supabase) => {
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  const q = String(req.query.q ?? '').trim();
  if (!q) return res.status(400).json({ error: 'q_required' });
  res.json({ brain: bCtx.brain, results: (await gtmBrain.searchFiles(supabase, req.workspaceId, q, viewerOf(req), bCtx)).map(fileRow) });
}));

gtmBrainV2Router.get('/proposals', wrap('GET /v2/gtm-brain/proposals', async (req, res, supabase) => {
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  const folder = gtmBrain.folderOf(req.query.folder ?? req.query.section)?.key ?? null;
  const path = req.query.path ? gtmBrain.normPath(String(req.query.path)) : null;
  res.json({ brain: bCtx.brain, proposals: (await gtmBrain.listProposals(supabase, req.workspaceId, { folder, path, viewer: viewerOf(req), ...bCtx })).map(proposalOut) });
}));

gtmBrainV2Router.post('/proposals', requireAction('brain.propose'), wrap('POST /v2/gtm-brain/proposals', async (req, res, supabase) => {
  const b = req.body ?? {};
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  // Archive, never delete (GET-1744): the person accepts it in the app, and restores it from the changelog.
  if (b.kind === 'archive') {
    const paths = Array.isArray(b.paths) ? b.paths : b.path ? [b.path] : [];
    const r = await gtmBrain.proposeArchive(supabase, req.workspaceId, { paths, reason: b.reason ?? null }, actorOf(req));
    if (r.skipped) return res.json({ skipped: r.skipped, left_out: r.left_out });
    return res.status(201).json({ proposal: proposalOut(r.proposal), left_out: r.left_out });
  }
  // A proposal made for a setup step counts on that step (brain { action: "setup" }). Setup research is
  // written into the file directly, a version noted "From setup research" (GET-1425), but only once the
  // user approved it in the chat (GET-1675): the agent shows the draft, asks, and sends `confirmed: true`.
  const step = b.step && gtmBrain.stepOf(b.step) ? b.step : null;
  const unconfirmed = setupConfirmGate(b);
  if (unconfirmed) return res.status(409).json(unconfirmed);
  const setup = !!step || b.origin === 'setup';
  const r = setup
    ? await gtmBrain.applySetup(supabase, req.workspaceId, b, actorOf(req), { writers: brainWriters(supabase, req.workspaceId), reason: b.reason ?? null, ...bCtx })
    : await gtmBrain.propose(supabase, req.workspaceId, b, actorOf(req), { origin: 'agent', reason: b.reason ?? null, ...bCtx });
  if (step && (r.applied || (r.proposal && !r.merged))) {
    const run = await gtmBrain.latestRun(supabase, req.workspaceId);
    if (run && run.status !== 'done') await gtmBrain.markStep(supabase, req.workspaceId, run.id, step, { status: 'running', add: 1 }).catch(() => null);
  }
  if (r.skipped) return res.json({ skipped: r.skipped });
  if (r.applied) return res.status(201).json({ applied: true, created: r.created, file: fileRow(r.file) });
  res.status(r.merged ? 200 : 201).json({ proposal: proposalOut(r.proposal), merged: r.merged, matched: r.matched ?? null });
}));

gtmBrainV2Router.get('/policy', wrap('GET /v2/gtm-brain/policy', async (req, res, supabase) => {
  const [state, reviewers, openGovernance] = await Promise.all([
    gtmBrain.loadApprovalPolicyState(supabase, req.workspaceId),
    gtmBrain.eligibleReviewers(supabase, req.workspaceId),
    gtmBrain.listProposals(supabase, req.workspaceId, { path: gtmBrain.GOVERNANCE_PATH, limit: 1 }).catch(() => []),
  ]);
  res.json({
    policy: state.policy,
    defaults: gtmBrain.DEFAULT_APPROVAL_POLICY,
    rules_meta: gtmBrain.APPROVAL_RULES_META,
    source_path: gtmBrain.GOVERNANCE_PATH,
    has_custom_file: state.hasFile,
    pending_proposal: openGovernance[0] ? proposalOut(openGovernance[0]) : null,
    reviewer_count: reviewers.length,
  });
}));

gtmBrainV2Router.get('/skills', wrap('GET /v2/gtm-brain/skills', async (req, res, supabase) => {
  const skills = await gtmBrain.listBrainSkills(supabase, req.workspaceId, viewerOf(req));
  res.json({ skills });
}));

gtmBrainV2Router.post('/brand-check', wrap('POST /v2/gtm-brain/brand-check', async (req, res, supabase) => {
  const b = req.body ?? {};
  const result = await gtmBrain.runBrandVerification(supabase, req.workspaceId, {
    draft: b.draft ?? b.text ?? '',
    assetType: b.asset_type ?? b.assetType ?? 'general',
    audience: b.audience ?? '',
  });
  res.json(result);
}));

gtmBrainV2Router.post('/proposals/:id/reassign', requireAction('brain.decide'), wrap('POST /v2/gtm-brain/proposals/:id/reassign', async (req, res, supabase) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
  const targetBrain = String(req.body?.brain ?? req.body?.brain_id ?? '').trim();
  if (!targetBrain) return res.status(400).json({ error: 'brain_required' });
  const r = await gtmBrain.reassignProposalBrain(supabase, req.workspaceId, req.params.id, targetBrain);
  res.json({ proposal: proposalOut(r.proposal), brain: r.brain, unchanged: !!r.unchanged });
}));

gtmBrainV2Router.post('/proposals/:id/:decision(accept|dismiss)', requireAction('brain.decide'), wrap('POST /v2/gtm-brain/proposals/:id', async (req, res, supabase) => {
  if (!UUID.test(req.params.id)) return res.status(400).json({ error: 'invalid_id' });
  const r = await gtmBrain.decideProposal(supabase, req.workspaceId, req.params.id, req.params.decision, actorOf(req), {
    writers: brainWriters(supabase, req.workspaceId),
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

gtmBrainV2Router.put('/file', wrap('PUT /v2/gtm-brain/file', async (req, res, supabase) => {
  const b = req.body ?? {};
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  const path = gtmBrain.normPath(b.path);
  if (!path || typeof b.text !== 'string') return res.status(400).json({ error: 'path_and_text_required' });
  const actor = actorOf(req);
  const personal = gtmBrain.isPersonalPath(path);
  // An agent writes its own person's instructions; anything else checks permissions and approval policy.
  if (personal) {
    const mine = actor.userId ? await gtmBrain.personalFile(supabase, req.workspaceId, actor.userId) : null;
    if (mine?.path !== path) return res.status(404).json({ error: 'not_found' });
  }
  const existing = personal ? null : await gtmBrain.getFile(supabase, req.workspaceId, path, viewerOf(req), { versions: false, ...bCtx });
  const gate = await gtmBrain.requiresProposalForWrite(supabase, req.workspaceId, {
    path,
    row: existing,
    nextText: b.text,
    actor,
    origin: 'agent',
  });
  if (gate.required) {
    if (!can(principalFromReq(req), 'brain.propose')) return res.status(403).json({ error: 'forbidden', action: 'brain.propose' });
    const defaultReason = path === gtmBrain.GOVERNANCE_PATH ? 'Updated approval policy' : 'Routed agent edit to proposal for review';
    const r = await gtmBrain.propose(supabase, req.workspaceId, { path, replace: b.text, title: b.title ?? null, reason: b.reason ?? b.note ?? defaultReason }, actor, { origin: 'agent', requireEvidence: false, match: false, ...bCtx });
    return res.status(202).json({ proposal: proposalOut(r.proposal ?? null), routed_to_proposal: true, reason: gate.reason, skipped: r.skipped ?? null });
  }
  if (!personal && !can(principalFromReq(req), 'brain.write')) return res.status(403).json({ error: 'forbidden', action: 'brain.write' });
  // A new objection, competitor or persona the brain already has under another name adds to that file (GET-1429).
  if (!personal && !existing && bCtx.isDefaultBrain) {
    const added = await agentWriteToMatch(supabase, req.workspaceId, { path, text: b.text }, actor);
    if (added) return res.status(202).json({ matched: added.matched, proposal: added.proposal ? proposalOut(added.proposal) : null, skipped: added.skipped });
  }
  const row = await gtmBrain.writeFile(supabase, req.workspaceId, { path, text: b.text, title: b.title ?? null }, actor,
    { writers: brainWriters(supabase, req.workspaceId), note: String(b.note ?? 'Written by an agent').slice(0, 200), ...bCtx });
  res.json({ brain: bCtx.brain, file: fileRow(gtmBrain.fileOf(row)) });
}));

// A skill's result kept as a dated report (GET-1895): brain/reports/<kind>/<day>-<title>.md. A record,
// not strategy, so it is written, not proposed; anyone who may suggest Brain changes may keep one.
gtmBrainV2Router.post('/reports', requireAction('brain.propose'), wrap('POST /v2/gtm-brain/reports', async (req, res, supabase) => {
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  const f = reportFile(req.body ?? {});
  if (f.error) return res.status(400).json(f);
  const row = await gtmBrain.writeFile(supabase, req.workspaceId, { path: f.path, text: f.text, title: f.title }, actorOf(req),
    { writers: brainWriters(supabase, req.workspaceId), note: 'A report kept by an agent', ...bCtx });
  res.status(201).json({ brain: bCtx.brain, file: fileRow(gtmBrain.fileOf(row)) });
}));

gtmBrainV2Router.post('/file/move', requireAction('brain.write'), wrap('POST /v2/gtm-brain/file/move', async (req, res, supabase) => {
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  res.json(await gtmBrain.renameFile(supabase, req.workspaceId, req.body?.from, req.body?.to, actorOf(req), { writers: brainWriters(supabase, req.workspaceId), ...bCtx }));
}));

gtmBrainV2Router.put('/items', requireAction('brain.write'), wrap('PUT /v2/gtm-brain/items', async (req, res, supabase) => {
  const b = req.body ?? {};
  const bCtx = await resolveBrainCtx(supabase, req.workspaceId, brainParam(req));
  if (b.id != null && !UUID.test(String(b.id))) return res.status(400).json({ error: 'invalid_id' });
  const r = await gtmBrain.applyDirect(supabase, req.workspaceId, { item_id: b.id ?? b.item_id ?? null, path: b.path ?? null, section: b.section, title: b.title, body: b.body ?? null,
    fields: b.fields ?? {}, evidence: b.evidence ?? {}, links: b.links ?? null }, actorOf(req), { writers: brainWriters(supabase, req.workspaceId), note: String(b.note ?? 'Written by an agent').slice(0, 300), origin: 'agent', ...bCtx });
  if (r.routed_to_proposal) {
    return res.status(202).json({
      proposal: proposalOut(r.proposal ?? null),
      routed_to_proposal: true,
      changed: false,
      merged: !!r.merged,
      skipped: r.skipped ?? null,
      matched: r.matched ?? null,
    });
  }
  res.json({ file: fileRow(r.file), changed: r.changed, matched: r.matched ?? null });
}));

gtmBrainV2Router.post('/tidy', requireAction('brain.propose'), wrap('POST /v2/gtm-brain/tidy', async (req, res, supabase) => {
  const folder = gtmBrain.folderOf(req.body?.folder)?.key ?? null;
  res.json(await tidyNow(supabase, req.workspaceId, actorOf(req), { folder, preview: !!req.body?.preview }));
}));

gtmBrainV2Router.post('/setup', requireAction('brain.propose'), wrap('POST /v2/gtm-brain/setup', async (req, res, supabase) => {
  // Onboarding in a chat starts here (GET-1675): the agent asks for the website and sends it with the
  // first setup call. The website and name are the team's, so only an admin key may set them.
  const { website: rawSite, name } = req.body ?? {};
  if (rawSite != null || name != null) {
    if (req.viewerScope !== 'admin') return res.status(403).json({ error: 'admin_key_required', detail: 'Only a workspace admin can set the company website and name.' });
    const website = rawSite != null ? normalizeWebsite(rawSite) : null;
    if (rawSite != null && !website) return res.status(400).json({ error: 'invalid_website', detail: 'Send the company website, e.g. harborline.example or https://harborline.example.' });
    await setWorkspaceIdentity(supabase, req.workspaceId, { name, website });
  }
  res.json(await agentSetupPlan(supabase, req.workspaceId, actorOf(req).userId));
}));

gtmBrainV2Router.post('/setup/steps/:id', requireAction('brain.propose'), wrap('POST /v2/gtm-brain/setup/steps/:id', async (req, res, supabase) => {
  const status = ['done', 'skipped'].includes(req.body?.status) ? req.body.status : null;
  if (!status || !gtmBrain.stepOf(req.params.id)) return res.status(400).json({ error: 'invalid_step_or_status' });
  const run = await gtmBrain.startRun(supabase, req.workspaceId, { userId: actorOf(req).userId, mode: 'agent' });
  await gtmBrain.markStep(supabase, req.workspaceId, run.id, req.params.id, { status, note: req.body?.note ? String(req.body.note).slice(0, 200) : null });
  res.json(await agentSetupPlan(supabase, req.workspaceId, actorOf(req).userId));
}));

gtmBrainV2Router.post('/learn', requireAction('brain.propose'), wrap('POST /v2/gtm-brain/learn', async (req, res, supabase) => {
  const r = await learnNow(supabase, req.workspaceId);
  const proposals = await gtmBrain.listProposals(supabase, req.workspaceId, { limit: 50 });
  res.json({ ...r, proposals: proposals.map(proposalOut) });
}));
