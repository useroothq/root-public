// The GTM Brain in the workspace's git repo (GET-1415): brain/ syncs both ways as files.
//
// When the workspace has a repo connected (Settings > Knowledge, lib/contextRepo.mjs), every shared
// brain file lives in it at its own path (brain/competitors/attio.md), folders and all:
//   - app → repo: every brain write is one commit (core brain/sync.mjs announces it; registerBrainRepoSync
//     listens). The message names what changed and the evidence behind it ("competitors/attio.md: +2
//     lines from 3 calls (Acme, 4 Nov; Brightwell, 6 Nov) · accepted by Bennet"); the author is who did
//     it, the committer is Root. A write this process did not see (the worker's) goes with the next
//     read of the repo: every brain file changed since its last sync is pushed then.
//   - repo → app: an edit in the repo becomes a new version of the file, by the commit's author with
//     the commit message as its note; a new .md under brain/ becomes a new brain file.
//   - both changed since the last sync: nothing is lost. The repo's text becomes a suggested update to
//     the file (a diff a person accepts or dismisses), and the brain's text goes to the repo.
// A member's own file (brain/people/<name>.md) never goes to the repo and is never read from it. A file
// the flat sync already keeps (the About us file, with its own place in the repo) stays with it. With
// no repo connected nothing here runs.
import { gtmBrain } from '@useroothq/core';
import { loadContextRepo, tokenOf, putPath, readPath, deletePath, lastCommit, authorFor, syncable, ROOT } from './contextRepo.mjs';
import { fetchBlob } from './personalGithub.mjs';
import { brainWriters } from './gtmBrain.mjs';

const BRAIN_COLS = 'id, workspace_id, brain_id, title, kind, body, path, folder, visibility, document_id, created_by, updated_by, updated_at, repo_path, git_sha, repo_synced_at';
const MAX_PULL = 300;
const now = () => new Date().toISOString();

/** Resolve the workspace's default (primary) brain id so GitHub repo sync never mixes secondary brains. */
async function defaultBrainIdOf(sb, ws) {
  try {
    const resolved = await gtmBrain.resolveBrain(sb, ws);
    return resolved?.brain?.id ?? null;
  } catch {
    return null;
  }
}

/** True when a workspace_context_files row belongs to the workspace's default brain (or legacy NULL). */
function isDefaultBrainRow(row, defaultBrainId) {
  if (!row) return false;
  if (!defaultBrainId) return true;
  return !row.brain_id || row.brain_id === defaultBrainId;
}

/**
 * Does this brain file sync as a file under brain/? Shared, its own text, not personal, not the flat
 * sync's. A repo path elsewhere under brain/ is a move still to push (GET-1416). Pure.
 */
export function brainSyncable(f) {
  return !!f && typeof f.path === 'string' && f.path.startsWith('brain/') && !gtmBrain.isPersonalPath(f.path)
    && f.visibility === 'workspace' && !f.document_id && !syncable(f) && (!f.repo_path || f.repo_path === f.path || brainRepoPath(f.repo_path) || isArchiveRepoPath(f.repo_path));
}
/** Is the file archived (taken out of the brain, or merged into another file)? Pure. */
const archived = (f) => gtmBrain.parseFile(f?.body ?? '').meta?.status === 'archived';

/** Where an archived file lives in the repo (GET-1744): brain/_archive/ plus its own path. Pure. */
export const ARCHIVE_DIR = 'brain/_archive';
export const archiveRepoPath = (path) => `${ARCHIVE_DIR}/${String(path).replace(/^brain\//, '')}`;
export const isArchiveRepoPath = (p) => typeof p === 'string' && p.startsWith(`${ARCHIVE_DIR}/`);

/** A repo path the brain may read: an .md under brain/, already normal, not a member's own, not the archive. Pure. */
export const brainRepoPath = (p) => typeof p === 'string' && /^brain\/.+\.md$/i.test(p) && !isArchiveRepoPath(p) && gtmBrain.normPath(p) === p && !gtmBrain.isPersonalPath(p);

/** Who a commit names as its author for a brain write: the person, else Root. */
async function authorOfActor(sb, actor) {
  if (actor?.kind === 'person' && actor.userId) return (await authorFor(sb, { kind: 'person', userId: actor.userId })) ?? ROOT;
  return ROOT;
}

/** The actor with a name, for the message: a person's (or their agent's) name from users. */
async function named(sb, actor = {}) {
  if (actor.name || !actor.userId) return actor;
  const { data: u } = await sb.from('users').select('name, email').eq('id', actor.userId).maybeSingle();
  return { ...actor, name: u?.name || String(u?.email ?? '').split('@')[0] || null };
}

/** Resolve human-readable reviewer names on an approval record for git commit trailers (GET-1977). */
async function enrichApprovalNames(sb, approval) {
  if (!approval) return null;
  const ids = [...new Set((approval.reviewers ?? []).map((r) => r?.user_id).filter(Boolean))];
  if (!ids.length) return approval;
  const { data: users } = await sb.from('users').select('id, name, email').in('id', ids).then((r) => r, () => ({ data: [] }));
  const byId = new Map((users ?? []).map((u) => [u.id, u.name || u.email || u.id]));
  return {
    ...approval,
    reviewer_names: ids.map((id) => byId.get(id) ?? id),
  };
}

/**
 * The repo's text, kept as a conflict proposal so both versions and who changed what are preserved
 * and surfaced to the owner instead of silently overwriting either side (GET-1977).
 */
async function keepRepoText(sb, ws, file, text, commit, { authoritative = 'brain', repoSha = null, brainId = null } = {}) {
  const who = commit?.author?.name ? ` by ${commit.author.name}` : '';
  const conflict = {
    path: file.path,
    authoritative,
    repo_sha: repoSha ?? null,
    commit_sha: commit?.sha ?? null,
    commit_author: commit?.author?.name ?? null,
    commit_message: commit?.message ?? null,
    commit_at: commit?.at ?? null,
    app_revision: gtmBrain.revisionOf(file.body ?? ''),
    repo_revision: gtmBrain.revisionOf(text ?? ''),
    detected_at: now(),
  };
  return gtmBrain.propose(sb, ws, {
    path: file.path, replace: text,
    evidence: { sources: [{ title: `Repo commit${commit?.sha ? ` ${String(commit.sha).slice(0, 7)}` : ''}: ${commit?.message || 'edited in the repo'}${who}` }] },
  }, { kind: 'agent', userId: null, name: commit?.author?.name ?? null }, {
    origin: 'repo', requireEvidence: false, match: false,
    reason: `Sync conflict${who}: both Brain and GitHub changed (authoritative: ${authoritative}). Review the diff to resolve.`,
    extraFields: { sync_conflict: conflict },
    ...(brainId ? { brainId, isDefaultBrain: true } : {}),
  }).catch(e => { console.warn('[brain-repo] repo text not kept as a suggestion:', file.path, e?.message ?? e); return null; });
}

/** Open Brain sync conflicts awaiting human resolution (GET-1977). */
export async function listBrainSyncConflicts(sb, ws) {
  try {
    const open = await gtmBrain.listProposals(sb, ws, { status: 'proposed', limit: 200 });
    return open
      .filter((p) => p?.fields?.sync_conflict)
      .map((p) => ({
        proposal_id: p.id,
        path: p.path,
        reason: p.reason ?? null,
        ...p.fields.sync_conflict,
      }));
  } catch {
    return [];
  }
}

/** Short human summary for workspace_context_repos.last_error when sync conflicts are open. Pure. */
export function formatConflictSummary(conflicts) {
  const list = Array.isArray(conflicts) ? conflicts : [];
  if (!list.length) return null;
  const paths = [...new Set(list.map((c) => String(c.path ?? '').replace(/^brain\//, '')).filter(Boolean))];
  const shown = paths.slice(0, 3).join(', ');
  const extra = paths.length > 3 ? ` (+${paths.length - 3} more)` : '';
  return `Sync conflict on ${shown}${extra}. Review and resolve in Changelog before pushing.`;
}

/**
 * What the brain folder of a repo holds (GET-1543): 'empty' (nothing under brain/), 'brain' (a Brain
 * already, it has brain/BRAIN.md) or 'other' (files we did not write). Pure.
 */
export function brainFolderState(tree) {
  const files = (tree ?? []).filter(t => t?.type === 'blob' && String(t.path ?? '').startsWith('brain/'));
  if (!files.length) return 'empty';
  return files.some(t => t.path === 'brain/BRAIN.md') ? 'brain' : 'other';
}

/** How a suggestion made at connect says so: the start of its reason (GET-1543). */
const AT_CONNECT = 'Was in the repo when it was connected';
/** The repo blob a suggestion from connect holds, from its source link's #blob= (newest first). Pure. */
export function suggestedSha(evidence) {
  for (const s of evidence?.sources ?? []) { const m = /#blob=([\w-]+)$/i.exec(String(s?.url ?? '')); if (m) return m[1]; }
  return null;
}

/** A file only the repo has, there before it was connected: a suggested new file, by the commit's
 *  author, its source the file on GitHub (with the blob it holds, so a later repo edit refreshes it). */
async function suggestRepoFile(sb, ws, cfg, t, text, commit) {
  const who = commit?.author?.name ? ` by ${commit.author.name}` : '';
  const url = `https://github.com/${cfg.github_repo}/blob/${encodeURIComponent(cfg.github_branch || 'main')}/${t.path.split('/').map(encodeURIComponent).join('/')}#blob=${t.sha}`;
  return gtmBrain.propose(sb, ws, {
    path: t.path, replace: text,
    evidence: { sources: [{ url, title: `In the repo${commit?.sha ? ` (${String(commit.sha).slice(0, 7)})` : ''}: ${commit?.message || 'existing file'}${who}` }] },
  }, { kind: 'agent', userId: null, name: commit?.author?.name ?? null }, {
    origin: 'repo', requireEvidence: false, match: false,
    reason: `${AT_CONNECT}${who}. Add it to the Brain, or leave it out`,
  }).then(r => !!r?.proposal, (e) => { console.warn('[brain-repo] repo file not suggested:', t.path, e?.message ?? e); return false; });
}

/**
 * Commit one brain file. `message` names the change; `author` who made it. When the repo moved under
 * us with different text, a conflict proposal is opened and the remote file is NEVER silently
 * overwritten (GET-1977). -> { status: 'pushed' | 'conflict' | 'archived' | 'skipped' | 'failed' }
 */
export async function pushBrainFile(sb, ws, fileId, { message, author = ROOT, cfg = null } = {}) {
  try {
    const repo = cfg ?? await loadContextRepo(sb, ws);
    if (!repo?.auto_sync) return { status: 'skipped' };
    const { data: file } = await sb.from('workspace_context_files').select(BRAIN_COLS).eq('workspace_id', ws).eq('id', fileId).maybeSingle();
    const defaultBrainId = await defaultBrainIdOf(sb, ws);
    if (!brainSyncable(file) || !isDefaultBrainRow(file, defaultBrainId)) return { status: 'skipped' };
    const token = tokenOf(repo);
    if (!token) throw new Error('The repo token cannot be read. Connect the repo again.');
    const msg = String(message || `${file.path.replace(/^brain\//, '')}: updated · by Root`).slice(0, 1000);
    // Archived (taken out, merged into another file, GET-1416): moved to brain/_archive/, kept with its
    // history, so git reads a move and a restore moves it back (GET-1744).
    if (archived(file)) {
      const dest = archiveRepoPath(file.path);
      if (file.repo_path === dest) return { status: 'skipped' };
      const there = await readPath(token, repo, dest).catch(() => null);
      let sha;
      try {
        sha = await putPath(token, repo, dest, file.body ?? '', { message: msg, author, sha: there?.sha ?? null });
      } catch (e) {
        if (e.code === 'stale') {
          await sb.from('workspace_context_repos').update({ sync_status: 'conflict', last_error: `Archive conflict on ${dest}. Retry sync.`, updated_at: now() }).eq('workspace_id', ws).then(() => {}, () => {});
          return { status: 'conflict', path: dest };
        }
        throw e;
      }
      if (file.repo_path) await deletePath(token, repo, file.repo_path, { message: msg, author, sha: file.git_sha }).catch(e => console.warn('[brain-repo] archived file not moved out:', file.repo_path, e?.message ?? e));
      await sb.from('workspace_context_files').update({ repo_path: dest, git_sha: sha, repo_synced_at: now() }).eq('workspace_id', ws).eq('id', file.id);
      return { status: 'archived', path: dest, ...(file.repo_path ? { moved_from: file.repo_path } : {}) };
    }
    // Moved (a rename, the layout move): the new path is written, then the old one goes, so git reads a move.
    const movedFrom = file.repo_path && file.repo_path !== file.path ? file.repo_path : null;
    if (movedFrom) file.git_sha = (await readPath(token, repo, file.path))?.sha ?? null;
    let sha;
    try {
      sha = await putPath(token, repo, file.path, file.body ?? '', { message: msg, author, sha: file.git_sha });
    } catch (e) {
      if (e.code !== 'stale') throw e;
      const theirs = await readPath(token, repo, file.path);
      if (theirs && theirs.text !== (file.body ?? '')) {
        const [commit, policy, reviewers] = await Promise.all([
          lastCommit(token, repo, file.path).catch(() => null),
          gtmBrain.loadApprovalPolicy(sb, ws),
          gtmBrain.eligibleReviewers(sb, ws),
        ]);
        const auth = gtmBrain.syncAuthorityForFile(policy, { path: file.path, trackedInRepo: true, isMultiReviewer: reviewers.length >= 2 });
        const prop = await keepRepoText(sb, ws, file, theirs.text, commit, { authoritative: auth.authoritative, repoSha: theirs.sha, brainId: defaultBrainId });
        const conflicts = await listBrainSyncConflicts(sb, ws);
        await sb.from('workspace_context_repos').update({
          sync_status: 'conflict',
          last_error: formatConflictSummary(conflicts.length ? conflicts : [{ path: file.path }]),
          updated_at: now(),
        }).eq('workspace_id', ws).then(() => {}, () => {});
        return { status: 'conflict', path: file.path, proposal_id: prop?.proposal?.id ?? null, authoritative: auth.authoritative, commit: commit ?? null };
      }
      sha = theirs?.sha ?? await putPath(token, repo, file.path, file.body ?? '', { message: msg, author, sha: theirs?.sha ?? null });
    }
    if (movedFrom) await deletePath(token, repo, movedFrom, { message: msg, author }).catch(e => console.warn('[brain-repo] old path not removed:', movedFrom, e?.message ?? e));
    await sb.from('workspace_context_files').update({ repo_path: file.path, git_sha: sha, repo_synced_at: now() }).eq('workspace_id', ws).eq('id', file.id);
    const openConflicts = await listBrainSyncConflicts(sb, ws);
    await sb.from('workspace_context_repos').update({
      sync_status: openConflicts.length ? 'conflict' : 'ok',
      last_error: openConflicts.length ? formatConflictSummary(openConflicts) : null,
      last_synced_at: now(),
      last_synced_via: 'push',
      updated_at: now(),
    }).eq('workspace_id', ws);
    return { status: 'pushed', path: file.path, sha, ...(movedFrom ? { moved_from: movedFrom } : {}) };
  } catch (e) {
    console.warn('[brain-repo] push failed:', e?.message ?? e);
    await sb.from('workspace_context_repos').update({ sync_status: 'error', last_error: String(e?.message ?? e).slice(0, 300), updated_at: now() }).eq('workspace_id', ws).then(() => {}, () => {});
    return { status: 'failed', error: String(e?.message ?? e) };
  }
}

/** A brain write, as one commit: the message from what changed, the evidence, and approval provenance. Skips writes read from the repo. */
export async function pushBrainWrite(sb, ws, ev) {
  if (!ev?.file?.id || ev.actor?.kind === 'repo') return { status: 'skipped' };
  const cfg = await loadContextRepo(sb, ws).catch(() => null);
  if (!cfg?.auto_sync) return { status: 'skipped' };
  const [actor, approval] = await Promise.all([
    named(sb, ev.actor),
    enrichApprovalNames(sb, ev.approval ?? null),
  ]);
  const message = gtmBrain.brainCommitMessage({
    path: ev.path,
    before: ev.before,
    after: ev.after,
    evidence: ev.evidence,
    actor,
    note: ev.note,
    accepted: ev.accepted,
    proposalId: ev.proposalId ?? null,
    approval,
  });
  return pushBrainFile(sb, ws, ev.file.id, { message, author: await authorOfActor(sb, actor), cfg });
}

// One workspace's commits in the order its writes happened, off the request's path.
const queues = new Map();
/** Wait until every commit queued for the workspace is done (tests, shutdown). */
export const brainSyncIdle = (ws) => queues.get(ws) ?? Promise.resolve();

/** Listen to brain writes in this process (the API, at boot): each becomes a commit when a repo is connected. */
export function registerBrainRepoSync(sbOf = null) {
  return gtmBrain.onBrainWrite((db, ws, ev) => {
    if (ev?.actor?.kind === 'repo') return;
    const sb = sbOf ? sbOf() : db;
    const next = (queues.get(ws) ?? Promise.resolve()).then(() => pushBrainWrite(sb, ws, ev)).catch(e => console.warn('[brain-repo] commit failed:', e?.message ?? e));
    queues.set(ws, next);
    next.then(() => { if (queues.get(ws) === next) queues.delete(ws); });
  });
}

/** The message for a file pushed on catch-up: its newest version's note, author, and approval traceability. */
async function catchUpMessage(sb, ws, file) {
  const { data: vers } = await sb.from('workspace_context_file_versions').select('body, changelog, author_kind, author_user_id, author_name, based_on, created_at')
    .eq('workspace_id', ws).eq('file_id', file.id).order('created_at', { ascending: false }).limit(2);
  const [last, prev] = vers ?? [];
  const actor = await named(sb, last?.author_kind === 'person' ? { kind: 'person', userId: last.author_user_id, name: last.author_name ?? null } : { kind: 'system' });
  const approval = await enrichApprovalNames(sb, last?.based_on?.approval ?? null);
  const proposalId = last?.based_on?.proposal_id ?? null;
  return {
    message: gtmBrain.brainCommitMessage({
      path: file.path,
      before: file.repo_synced_at ? prev?.body ?? '' : '',
      after: file.body ?? '',
      actor,
      note: last?.changelog ?? null,
      accepted: !!proposalId || !!approval,
      proposalId,
      approval,
    }),
    author: await authorOfActor(sb, actor),
  };
}

/**
 * Files the repo deleted (GET-1661). A synced file whose path is gone from the branch is archived in the
 * brain (kept with its versions, so it can come back), by the repo, so nothing is pushed for it. When the
 * brain changed the file since its last sync, the brain's text wins and goes back to the repo. The fixed
 * files (BRAIN.md, the company file, the ICP) cannot be archived: they go back to the repo. Nothing is
 * archived when the tree may be incomplete (GitHub cut it short) or when most of the brain vanished at
 * once (a wrong branch, a wiped folder): those files go back to the repo instead.
 */
async function applyRepoDeletions(sb, cfg, tree, out) {
  const ws = cfg.workspace_id;
  const inRepo = new Set((tree ?? []).filter(t => t.type === 'blob').map(t => t.path));
  const inArchive = new Map((tree ?? []).filter(t => t.type === 'blob' && isArchiveRepoPath(t.path)).map(t => [t.path, t.sha]));
  const defaultBrainId = await defaultBrainIdOf(sb, ws);
  const { data: rows } = await sb.from('workspace_context_files').select(BRAIN_COLS).eq('workspace_id', ws).like('path', 'brain/%');
  const synced = (rows ?? []).filter(f => isDefaultBrainRow(f, defaultBrainId) && brainSyncable(f) && f.git_sha && f.repo_path === f.path && !archived(f));
  const gone = synced.filter(f => !inRepo.has(f.path));
  if (!gone.length) return;
  const restoreAll = tree?.truncated || (gone.length > 20 && gone.length * 2 > synced.length);
  if (restoreAll) console.warn('[brain-repo] not archiving', gone.length, 'files missing from', cfg.github_repo, tree?.truncated ? '(tree cut short)' : '(most of the brain at once)');
  const writers = brainWriters(sb, ws);
  for (const f of gone) {
    const appChanged = !f.repo_synced_at || String(f.updated_at ?? '') > String(f.repo_synced_at);
    if (!restoreAll && !appChanged) {
      try {
        const c = await lastCommit(tokenOf(cfg), cfg, f.path).catch(() => null);
        await gtmBrain.archiveFile(sb, ws, f.path, { kind: 'repo', userId: null, name: c?.author?.name ?? null }, { writers, note: c?.message ? `Removed in the repo: ${c.message}`.slice(0, 200) : 'Removed in the repo' });
        // Moved to brain/_archive/ in the repo: that copy is the file's place there now, so a restore moves it back.
        const kept = inArchive.get(archiveRepoPath(f.path)) ?? null;
        await sb.from('workspace_context_files').update({ repo_path: kept ? archiveRepoPath(f.path) : null, git_sha: kept, repo_synced_at: now() }).eq('workspace_id', ws).eq('id', f.id);
        out.removed++;
        continue;
      } catch (e) {
        if (e?.message !== 'fixed_file' && e?.code !== 'fixed_file') console.warn('[brain-repo] not archived after a repo delete:', f.path, e?.message ?? e);
      }
    }
    // Back to the repo: the next push writes it as a new file.
    await sb.from('workspace_context_files').update({ git_sha: null, repo_synced_at: null }).eq('workspace_id', ws).eq('id', f.id);
    out.restored++;
  }
}

/**
 * Every brain file the repo has not seen as it is now, committed (GET-1661): a write another process
 * made (the worker's), or a push that failed. `settleMs` leaves a file written that recently to the API's
 * own queue, so the two do not commit the same write at once. -> how many were pushed.
 */
export async function pushPendingBrainFiles(sb, cfg, { settleMs = 0, at = Date.now(), skipPaths = null } = {}) {
  const ws = cfg.workspace_id;
  const openConflicts = await listBrainSyncConflicts(sb, ws);
  const blocked = new Set([...(skipPaths ?? []), ...openConflicts.map((c) => c.path)]);
  const defaultBrainId = await defaultBrainIdOf(sb, ws);
  const { data: fresh } = await sb.from('workspace_context_files').select(BRAIN_COLS).eq('workspace_id', ws).like('path', 'brain/%');
  let pushed = 0;
  for (const f of (fresh ?? []).filter(r => isDefaultBrainRow(r, defaultBrainId) && brainSyncable(r))) {
    if (blocked.has(f.path)) continue;
    if (f.repo_synced_at && String(f.updated_at ?? '') <= String(f.repo_synced_at)) continue;
    if (settleMs && f.updated_at && at - Date.parse(f.updated_at) < settleMs) continue;
    const { message, author } = await catchUpMessage(sb, ws, f);
    if ((await pushBrainFile(sb, ws, f.id, { message, author, cfg })).status === 'pushed') pushed++;
  }
  return pushed;
}

/** The pending-push pass for every connected repo (the worker, every 5 minutes, GET-1661). */
export async function pushPendingBrainRepos(sb, { at = Date.now() } = {}) {
  const { data, error } = await sb.from('workspace_context_repos').select('*').eq('auto_sync', true);
  if (error) return { repos: 0, pushed: 0 };
  let pushed = 0;
  for (const cfg of data ?? []) {
    try { pushed += await pushPendingBrainFiles(sb, cfg, { settleMs: 60_000, at }); }
    catch (e) { console.warn('[brain-repo] pending push failed:', cfg.github_repo, e?.message ?? e); }
  }
  return { repos: (data ?? []).length, pushed };
}

/**
 * Both ways, once (the flat sync's pull calls it with the tree it read): the repo's brain/ files into
 * the brain, then every brain file changed since its last sync out to the repo.
 *
 * `first` (the sync right after connecting, GET-1543): a file only the repo has is not filed into the
 * brain but suggested, for a person to accept or dismiss; once a person has decided on a repo file's
 * suggestion, later syncs leave that file alone. Files outside brain/ are never written or removed.
 * -> { pulled, created, suggested, kept_both, pushed, unchanged, folder }
 */
export async function syncBrainRepo(sb, cfg, { token, tree, first = false }) {
  const ws = cfg.workspace_id;
  const [policy, reviewers] = await Promise.all([
    gtmBrain.loadApprovalPolicy(sb, ws),
    gtmBrain.eligibleReviewers(sb, ws),
  ]);
  const isMultiReviewer = reviewers.length >= 2;
  const out = {
    pulled: 0,
    created: 0,
    suggested: 0,
    proposed_from_repo: 0,
    kept_both: 0,
    pushed: 0,
    unchanged: 0,
    failed: 0,
    conflicts: [],
    authority: policy.sync_authority,
    folder: brainFolderState(tree),
  };
  const defaultBrainId = await defaultBrainIdOf(sb, ws);
  const { data: rows, error } = await sb.from('workspace_context_files').select(BRAIN_COLS).eq('workspace_id', ws).like('path', 'brain/%');
  if (error) return out;   // no brain here yet
  const scopedRows = (rows ?? []).filter(r => isDefaultBrainRow(r, defaultBrainId));
  const byPath = new Map(scopedRows.filter(r => r.path).map(r => [r.path, r]));
  // A file's old repo path while its move is not pushed yet, and the layout before GET-1416: never read
  // back in (the old text would land on the moved file).
  const moving = new Set(scopedRows.filter(r => r.repo_path && r.repo_path !== r.path).map(r => r.repo_path));
  const writers = brainWriters(sb, ws);
  // Repo files suggested because they were there at connect (GET-1543), plus dismissed repo-origin
  // proposals (conflict or team review) keyed by (path, repo_sha) so dismissing a GitHub diff keeps
  // the Brain version for that remote blob SHA instead of looping forever on subsequent polls.
  const { data: seen } = await sb.from('brain_proposals').select('path, status, reason, evidence, fields').eq('workspace_id', ws).eq('origin', 'repo').then(r => r, () => ({ data: [] }));
  const held = new Map();
  const dismissedShas = new Set();
  for (const p of seen ?? []) {
    if (!p?.path) continue;
    if (p.status === 'dismissed') {
      const rsha = p.fields?.sync_conflict?.repo_sha ?? p.fields?.repo_sha ?? null;
      if (rsha) dismissedShas.add(`${p.path}:${rsha}`);
    }
    if (byPath.has(p.path) || !String(p.reason ?? '').startsWith(AT_CONNECT)) continue;
    const prev = held.get(p.path);
    if (!prev || p.status === 'proposed') held.set(p.path, { status: p.status, sha: suggestedSha(p.evidence) });
  }
  const connectedAt = String(cfg.created_at ?? '');
  const mark = (id, path, sha) => sb.from('workspace_context_files').update({ repo_path: path, git_sha: sha, repo_synced_at: now() }).eq('workspace_id', ws).eq('id', id);
  const conflictPaths = new Set();

  for (const t of (tree ?? []).filter(x => x.type === 'blob' && brainRepoPath(x.path)).slice(0, MAX_PULL)) {
    if (moving.has(t.path) || gtmBrain.legacyTarget(t.path)) continue;
    const file = byPath.get(t.path);
    if (file && !brainSyncable(file)) continue;
    if (file && file.git_sha === t.sha) { out.unchanged++; continue; }
    if (dismissedShas.has(`${t.path}:${t.sha}`)) { out.unchanged++; continue; }
    // Held by a suggestion from connect: decided, or the repo has not moved since: nothing to read.
    const hold = !file ? held.get(t.path) : null;
    if (hold && (hold.status !== 'proposed' || hold.sha === t.sha)) { out.unchanged++; continue; }
    const auth = gtmBrain.syncAuthorityForFile(policy, { path: t.path, trackedInRepo: true, isMultiReviewer });
    if (auth.pull_allowed === false) { out.unchanged++; continue; }
    try {
      const text = (await fetchBlob(token, cfg.github_repo, t.sha)) ?? '';
      const c = await lastCommit(token, cfg, t.path);
      const note = c?.message || 'Edited in the repo';
      const actor = { kind: 'repo', userId: null, name: c?.author?.name ?? null };
      const repoCommit = {
        sha: c?.sha ?? t.sha,
        blob_sha: t.sha,
        message: note,
        author: c?.author?.name ?? null,
        at: c?.at ?? null,
        repo: cfg.github_repo,
        branch: cfg.github_branch || 'main',
        authoritative: auth.authoritative,
      };
      if (!file) {
        // There before the repo was connected (the first sync, or a file it did not reach), or an open
        // suggestion the repo has moved on from: suggested, never filed behind a person's back (GET-1543).
        const before = first || !!hold || (!!c?.at && !!connectedAt && String(c.at) < connectedAt);
        if (before) {
          if (await suggestRepoFile(sb, ws, cfg, t, text, c)) out.suggested++;
          continue;
        }
        if (auth.requires_proposal_from_repo) {
          const who = c?.author?.name ? ` by ${c.author.name}` : '';
          await gtmBrain.propose(sb, ws, {
            path: t.path,
            replace: text,
            evidence: { sources: [{ title: `Repo commit${c?.sha ? ` ${String(c.sha).slice(0, 7)}` : ''}: ${note}${who}` }] },
          }, { kind: 'agent', userId: null, name: c?.author?.name ?? null }, {
            origin: 'repo',
            requireEvidence: false,
            match: false,
            reason: `Added in GitHub${who} (authoritative: ${auth.authoritative}). Review to accept into the shared Brain.`,
            extraFields: { repo_sha: t.sha },
          });
          out.proposed_from_repo++;
          continue;
        }
        const row = await gtmBrain.writeFile(sb, ws, { path: t.path, text }, actor, { writers, note: `Added in the repo: ${note}`.slice(0, 200), repoCommit });
        await mark(row.id, t.path, t.sha);
        out.created++;
        continue;
      }
      if (text === (file.body ?? '')) { await mark(file.id, t.path, t.sha); out.unchanged++; continue; }
      const appChanged = !file.repo_synced_at || String(file.updated_at ?? '') > String(file.repo_synced_at);
      if (appChanged) {
        // GET-1977: both changed — surface the conflict with both versions & authoritative side; NEVER silently overwrite GitHub.
        const prop = await keepRepoText(sb, ws, file, text, c, { authoritative: auth.authoritative, repoSha: t.sha, brainId: defaultBrainId });
        conflictPaths.add(file.path);
        out.conflicts.push({
          proposal_id: prop?.proposal?.id ?? null,
          path: file.path,
          authoritative: auth.authoritative,
          commit_sha: c?.sha ?? null,
          commit_author: c?.author?.name ?? null,
          commit_message: note,
        });
        out.kept_both++;
        continue;
      }
      if (auth.requires_proposal_from_repo) {
        const who = c?.author?.name ? ` by ${c.author.name}` : '';
        await gtmBrain.propose(sb, ws, {
          path: t.path,
          replace: text,
          evidence: { sources: [{ title: `Repo commit${c?.sha ? ` ${String(c.sha).slice(0, 7)}` : ''}: ${note}${who}` }] },
        }, { kind: 'agent', userId: null, name: c?.author?.name ?? null }, {
          origin: 'repo',
          requireEvidence: false,
          match: false,
          reason: `Edited in GitHub${who} (authoritative: ${auth.authoritative}). Review to apply to the shared Brain.`,
          extraFields: { repo_sha: t.sha },
        });
        out.proposed_from_repo++;
        continue;
      }
      await gtmBrain.writeFile(sb, ws, { path: t.path, text }, actor, { writers, note: note.slice(0, 200), repoCommit });
      await mark(file.id, t.path, t.sha);
      out.pulled++;
    } catch (e) {
      out.failed++;
      console.warn('[brain-repo] not read from the repo:', t.path, e?.message ?? e);
    }
  }

  // Deleted in the repo (GET-1661): a file the repo had and no longer has.
  out.removed = 0; out.restored = 0;
  if (policy.sync_authority !== 'app_mirror') {
    await applyRepoDeletions(sb, cfg, tree, out);
  }

  // Out: every brain file the repo has not seen as it is now (skipping any file with an active conflict).
  out.pushed += await pushPendingBrainFiles(sb, cfg, { skipPaths: conflictPaths });
  const allConflicts = await listBrainSyncConflicts(sb, ws);
  if (allConflicts.length) out.conflicts = allConflicts;
  return out;
}
