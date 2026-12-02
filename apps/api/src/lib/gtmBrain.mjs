// The GTM Brain over HTTP (GET-1400; markdown files since GET-1410): what the app's routes (/api/brain)
// and the agents' door (/v2/gtm-brain) share. The brain itself is packages/core/src/brain.
//
// Roles (core policy, tool `brain`): anyone reads; a member suggests, accepts and dismisses; an admin
// writes an item directly. A member's edit in the app is saved as a suggestion, so nothing the whole
// team sells with changes without someone who may decide saying yes.

import { gtmBrain, can, visibleBook, inBook, privateHiddenIds } from '@useroothq/core';
import { rebuildScoringIfUnlearned } from './icpContextFile.mjs';
import { writeFoundation } from '../routes/v2/foundations.mjs';
import { learnedIcpModel } from './icpScorer.mjs';

const { BrainError } = gtmBrain;

/** The role a seat acts with: founder and owner are admins. */
export function seatRole(role) {
  const r = String(role ?? '').toLowerCase();
  return r === 'founder' || r === 'owner' ? 'admin' : ['admin', 'member', 'viewer'].includes(r) ? r : null;
}

/** What this role may do in the brain. Pure. */
export function brainRights(role) {
  const p = { kind: 'person', role: seatRole(role) };
  return { read: can(p, 'brain.read'), propose: can(p, 'brain.propose'), decide: can(p, 'brain.decide'), write: can(p, 'brain.write') };
}

/** The writers a linked item needs: the ICP goes through the one ICP write (writeFoundation keeps the learned model). */
export function brainWriters(supabase, workspaceId) {
  return {
    icp: async (body) => {
      const r = await writeFoundation(supabase, workspaceId, 'icp', { body_md: body });
      if (r?.error) throw new BrainError(r.error);
      return r;
    },
    // Once the ICP file is saved (GET-1531): the scorecard follows it, unless it has learned something.
    afterIcp: () => rebuildScoringIfUnlearned(supabase, workspaceId),
  };
}

/** An error as an HTTP answer: the brain's own codes keep their status; anything else is a 500. */
export function sendBrainError(res, err, label) {
  if (err instanceof BrainError || err?.code && err?.status && typeof err.code === 'string') {
    if (err.code === 'brain_not_ready') return res.status(503).json({ error: 'brain_not_ready', detail: 'The GTM Brain tables are not in this database yet (migration 2026_11_25_brain_files.sql).' });
    return res.status(err.status ?? 400).json({ error: err.code });
  }
  console.error(`[${label}]`, err);
  return res.status(500).json({ error: 'internal_error' });
}

/** A proposal as the app and agents read it: its diff, its stat, its evidence in a line. Pure. */
export const proposalOut = (p) => gtmBrain.proposalOut(p);

/** A file in a list: no text, no versions. Pure. */
export function fileRow(f) {
  if (!f) return null;
  const { body, content, versions, ...rest } = f;
  return rest;
}

/**
 * The brain's front page for a viewer: the top files, the folders with their files and counts, the
 * links between files (the graph), the open suggestions as diffs, the latest changes, and where their
 * own instructions are.
 */
export async function brainOverview(supabase, workspaceId, viewer = {}) {
  await gtmBrain.prepareBrain(supabase, workspaceId, { writers: brainWriters(supabase, workspaceId) });
  const [{ files, folders }, proposals, recent, links] = await Promise.all([
    gtmBrain.listTree(supabase, workspaceId, viewer),
    gtmBrain.listProposals(supabase, workspaceId, { limit: 200, viewer }),
    gtmBrain.recentChanges(supabase, workspaceId, viewer, { limit: 30 }),
    gtmBrain.brainLinks(supabase, workspaceId, viewer).catch(() => []),
  ]);
  const personal = viewer.userId ? await gtmBrain.personalFile(supabase, workspaceId, viewer.userId).catch(() => null) : null;
  return {
    files, folders, links, root: gtmBrain.BRAIN_PATH, personal: personal?.path ?? null,
    proposals: proposals.map(proposalOut), proposed: proposals.length, recent,
  };
}

/**
 * A file with what the right pane shows: links, backlinks, versions, and its open suggestion. A new
 * file that is only a suggestion yet comes back `pending` with no text, its suggestion attached (GET-1425).
 */
export async function fileView(supabase, workspaceId, ref, viewer = {}) {
  const file = (await gtmBrain.getFile(supabase, workspaceId, ref, viewer)) ?? (await gtmBrain.suggestedFile(supabase, workspaceId, ref, viewer));
  if (!file) return null;
  const proposals = await gtmBrain.listProposals(supabase, workspaceId, { path: file.path, viewer });
  return { ...file, proposals: proposals.map(proposalOut) };
}

/**
 * A change from someone who may not write directly, as a suggestion: their edit is the proposal, so
 * no evidence beyond their word is asked of a person. -> { proposal } | { skipped }
 */
export async function suggestChange(supabase, workspaceId, input, actor) {
  // A person's own edit is what they meant: it is never redirected to another file (GET-1429 matches agents' and the loop's).
  return gtmBrain.propose(supabase, workspaceId, { ...input, evidence: input.evidence ?? {} }, actor, { origin: 'person', requireEvidence: false, reason: input.reason ?? 'Suggested edit', match: false });
}

/**
 * An agent writing a NEW file in objections/, competitors/ or personas/ that is the same thing as one
 * the brain has (GET-1429): it becomes a suggestion adding to that file, never a second file.
 * -> { matched, proposal } | null (write it as asked)
 */
export async function agentWriteToMatch(supabase, workspaceId, { path, text }, actor) {
  const f = gtmBrain.readFile(path, text);
  if (!gtmBrain.MATCH_FOLDERS.includes(f.folder)) return null;
  const input = { path, title: f.title, body: f.content.replace(/^#\s+.+$/m, '').trim().split(/\n\s*\n/)[0] ?? null, fields: f.fields, evidence: f.evidence };
  const m = await gtmBrain.matchNewFile(supabase, workspaceId, input, actor);
  if (!m.match) return null;
  const r = await gtmBrain.propose(supabase, workspaceId, m.input, actor, { origin: 'agent', reason: m.input.reason, requireEvidence: false, match: false });
  return { matched: m.match, proposal: r.proposal ?? null, skipped: r.skipped ?? null };
}

/** Tidy up (GET-1429): near-duplicate files grouped by meaning, each group a suggested merge. */
export async function tidyNow(supabase, workspaceId, actor, { folder = null, preview = false } = {}) {
  await gtmBrain.prepareBrain(supabase, workspaceId, { writers: brainWriters(supabase, workspaceId) });
  const folders = folder && gtmBrain.MATCH_FOLDERS.includes(folder) ? [folder] : gtmBrain.MATCH_FOLDERS;
  return gtmBrain.tidyBrain(supabase, workspaceId, actor, { folders, preview: !!preview });
}

// ── The research setup (PR 2) ───────────────────────────────────────────────

/** The company the setup researches: its website (General, else a domain it owns) and name. */
export async function setupContext(supabase, workspaceId) {
  const { data: w } = await supabase.from('workspaces').select('name, website').eq('id', workspaceId).maybeSingle();
  let website = String(w?.website ?? '').trim().replace(/^https?:\/\//i, '').replace(/^www\./i, '').split('/')[0].toLowerCase() || null;
  if (!website) {
    const { data: own } = await supabase.from('workspace_own_domains').select('domain').eq('workspace_id', workspaceId).limit(1);
    website = own?.[0]?.domain ?? null;
  }
  return { website, company: w?.name ?? null };
}

/**
 * Start a server research run on the worker now (GET-1508) instead of at its next 15 second pass. Fire
 * and forget: the worker acks at once and works the run in the background. Without ROOT_WORKER_URL and
 * WORKER_SECRET, or with the worker down, nothing breaks: the 15 second pass picks the run up.
 * -> whether the worker took it.
 */
export async function kickSetupRun(runId, { env = process.env, fetchImpl = fetch } = {}) {
  const url = String(env.ROOT_WORKER_URL ?? '').trim(), secret = env.WORKER_SECRET;
  if (!runId || !url || !secret) return false;
  try {
    const r = await fetchImpl(`${url.replace(/\/+$/, '')}/internal/brain-setup/kick`, {
      method: 'POST', headers: { 'x-worker-secret': secret, 'content-type': 'application/json' },
      body: JSON.stringify({ runId }), signal: AbortSignal.timeout(3_000),
    });
    return !!r?.ok;
  } catch { return false; }
}

/** Where the setup stands: the latest run, its steps, and what the server can do itself. */
export async function setupState(supabase, workspaceId) {
  const [run, ctx, repo] = await Promise.all([
    gtmBrain.latestRun(supabase, workspaceId),
    setupContext(supabase, workspaceId),
    supabase.from('workspace_context_repos').select('github_repo').eq('workspace_id', workspaceId).maybeSingle().then(r => r?.data?.github_repo ?? null, () => null),
  ]);
  // What the person handed over at "Create your Brain" (GET-1518): the repo and the links the research reads first.
  const kept = run ? await gtmBrain.runSources(supabase, run.id) : {};
  const links = kept.links ?? [];
  // The server's research runs on our models only (see POST /api/brain/setup).
  const aiSource = 'credits';
  return {
    run: run ? { id: run.id, mode: run.mode, status: run.status, created_at: run.created_at, finished_at: run.finished_at } : null,
    steps: gtmBrain.runSteps(run?.steps ?? []).map(({ own_call, ...s }) => s),
    website: ctx.website, company: ctx.company, ai_source: aiSource,
    // The repo read at onboarding (GET-1543) when the run has one, else the synced repo.
    sources: { repo: kept.repo?.name ?? repo, links: Array.isArray(links) ? links : [] },
    // A web search on the server (competitors, hiring and stack, keywords) needs EXA_API_KEY.
    web_search: !!String(process.env.EXA_API_KEY ?? '').trim(),
  };
}

/** The plan an agent works from (brain { action: "setup" }), starting an agent run when none is open. */
export async function agentSetupPlan(supabase, workspaceId, userId) {
  const run = await gtmBrain.startRun(supabase, workspaceId, { userId, mode: 'agent' });
  const ctx = await setupContext(supabase, workspaceId);
  await gtmBrain.prepareBrain(supabase, workspaceId, { writers: brainWriters(supabase, workspaceId) });
  const brain = (await gtmBrain.brainDigest(supabase, workspaceId, { userId })).slice(0, 4000);
  return gtmBrain.agentPlan({ run, website: ctx.website, company: ctx.company, brain });
}

// ── The update loop (PR 3) ──────────────────────────────────────────────────

/**
 * Turn shared buyer evidence and closed deals into suggested updates now (the worker does the same
 * daily). The ICP part reads the learned model: Cloud's export when this build has it, else core's
 * (the same computeIcpModel, GET-1414). -> { proposed, merged, skipped, by }
 */
export async function learnNow(supabase, workspaceId) {
  const learned = await learnedIcpModel().catch(() => null);
  return gtmBrain.learnFromMemory(supabase, workspaceId, learned ? { icpModel: (db, ws) => learned.readIcpModel(db, ws) } : {});
}

const RUN_GAP_MS = 10 * 60_000;

/**
 * What changed on accounts, for the Brain's changelog (GET-1467): new facts read onto an account
 * (claims note.*) and its memory's points written or rewritten (memory_beliefs), one row per account
 * per run of updates (minutes apart). Only what this person may read: accounts in their book and not
 * someone else's private record; facts by the reader's own rule (`factRule.canSee`, the one the record
 * pages use); points only when shared with the team. -> [{ id, kind: 'account', entity_id, name,
 * domain, created_at, edits, created, points: [{ topic, text }] }]
 */
export async function accountChanges(supabase, workspaceId, viewer, { since = null, limit = 100, isAdmin = false, visibility = null, factRule = null } = {}) {
  const cap = Math.min(1000, limit * 8);
  let pq = supabase.from('memory_beliefs').select('id, topic_id, scope_entity_id, text, created_at, updated_at')
    .eq('workspace_id', workspaceId).eq('status', 'current').eq('audience', 'shared').not('scope_entity_id', 'is', null)
    .order('updated_at', { ascending: false }).limit(cap);
  if (since) pq = pq.gte('updated_at', since);
  let fq = factRule ? supabase.from('claims').select('id, entity_id, value, computed_at').eq('workspace_id', workspaceId)
    .like('property', 'note.%').is('invalid_at', null).order('computed_at', { ascending: false }).limit(3000) : null;
  if (fq && since) fq = fq.gte('computed_at', since);
  const [points, facts] = await Promise.all([pq, fq ?? { data: [] }]);
  const items = [
    ...(points.error ? [] : points.data ?? []).map((b) => ({ id: b.id, entity: b.scope_entity_id, at: b.updated_at, fresh: Math.abs(Date.parse(b.updated_at) - Date.parse(b.created_at)) < 1000, topic_id: b.topic_id, text: b.text })),
    ...(facts.error ? [] : facts.data ?? []).filter((f) => factRule.canSee({ id: f.id, entity_id: f.entity_id, metadata: f.value?.metadata ?? {} }))
      .map((f) => ({ id: f.id, entity: f.entity_id, at: f.computed_at, fresh: true, topic_id: null, text: String(f.value?.content ?? '').slice(0, 400) })),
  ].filter((x) => x.entity && x.text).sort((a, b) => String(b.at).localeCompare(String(a.at)));
  if (!items.length) return [];
  // `visibility` ({ book, hidden }) stands in for the dial in tests.
  const [book, hidden] = visibility ? [visibility.book, visibility.hidden] : await Promise.all([
    visibleBook(supabase, workspaceId, viewer.userId ?? null, { isAdmin }).catch(() => new Set()),
    privateHiddenIds(supabase, workspaceId, viewer.userId ?? null).then((r) => r.ids).catch(() => null),
  ]);
  if (!hidden) return [];
  const seen = items.filter((x) => inBook(book, x.entity) && !hidden.has(x.entity));
  // Runs: the same account, each update within RUN_GAP_MS of the next (newest first).
  const runs = [];
  const open = new Map();
  for (const x of seen) {
    const g = open.get(x.entity);
    if (g && Date.parse(g.last.at) - Date.parse(x.at) <= RUN_GAP_MS) { g.items.push(x); g.last = x; continue; }
    const n = { entity: x.entity, items: [x], last: x };
    open.set(x.entity, n); runs.push(n);
  }
  const page = runs.slice(0, limit);
  const ids = [...new Set(page.map((r) => r.entity))];
  const topicIds = [...new Set(page.flatMap((r) => r.items.map((x) => x.topic_id)).filter(Boolean))];
  const [claims, topics] = await Promise.all([
    ids.length ? supabase.from('claims').select('entity_id, property, value').eq('workspace_id', workspaceId).in('entity_id', ids).in('property', ['name', 'domain', 'company']).is('invalid_at', null) : { data: [] },
    topicIds.length ? supabase.from('memory_topics').select('id, name').in('id', topicIds) : { data: [] },
  ]);
  const info = new Map();
  for (const c of claims.data ?? []) { const m = info.get(c.entity_id) ?? {}; m[c.property] = typeof c.value === 'string' ? c.value : c.value?.value ?? String(c.value ?? ''); info.set(c.entity_id, m); }
  const topicName = new Map((topics.data ?? []).map((t) => [t.id, t.name]));
  const nameOf = (id) => info.get(id)?.name || info.get(id)?.company || null;
  return page.filter((r) => nameOf(r.entity)).map((r) => ({
    id: `account:${r.items[0].id}`, kind: 'account', entity_id: r.entity,
    name: nameOf(r.entity), domain: info.get(r.entity)?.domain || null,
    created_at: r.items[0].at, edits: r.items.length, created: r.items.every((x) => x.fresh),
    points: r.items.slice(0, 4).map((x) => ({ topic: x.topic_id ? topicName.get(x.topic_id) ?? null : null, text: x.text })),
  }));
}
