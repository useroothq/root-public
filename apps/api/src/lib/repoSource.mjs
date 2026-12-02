// A repo handed over at onboarding (GET-1543): a read-only source for the research, never the sync
// connection (Settings › Repository, lib/contextRepo.mjs). The token reads the folders asked for once,
// when the research starts, and is dropped: nothing is written to GitHub, no webhook is added, and the
// run keeps only what was read ({ name, branch, paths, docs }, see core brain/ownSources.mjs).
import { gtmBrain } from '@useroothq/core';
import { validateRepo, fetchTree, fetchBlob } from './personalGithub.mjs';

/** "https://github.com/harborline/gtm.git" -> "harborline/gtm", or null. Pure. */
export function repoName(input) {
  const n = String(input ?? '').trim().replace(/^https?:\/\/(www\.)?github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
  return /^[\w.-]+\/[\w.-]+$/.test(n) && !n.split('/').some(seg => seg === '.' || seg === '..') ? n : null;
}

/**
 * Read a repo's markdown under `paths` (subfolders too; the whole repo when none), at most the caps in
 * core. -> { name, branch, paths, docs: [{ path, text }], found } where `found` counts the readable files
 * there were. Throws a plain message when the repo or token is wrong.
 */
export async function readRepoSource(token, { repo, branch = null, paths = null } = {}) {
  const name = repoName(repo);
  if (!name) throw Object.assign(new Error('Give the repo as owner/name.'), { status: 400 });
  const tok = String(token ?? '').trim();
  if (!tok) throw Object.assign(new Error('A GitHub token is needed to read the repo.'), { status: 400 });
  let meta;
  try { meta = await validateRepo(tok, name); }
  catch (e) {
    const msg = /rejected/i.test(e?.message ?? '') ? 'Token rejected. Give it Contents: read on this repo.' : (e?.message ?? 'Could not read the repo.');
    throw Object.assign(new Error(msg), { status: 400 });
  }
  const full = meta.full_name || name;
  const br = String(branch ?? '').trim() || meta.default_branch || 'main';
  const folders = gtmBrain.cleanRepoPaths(paths);
  let tree;
  try { tree = await fetchTree(tok, full, br); }
  catch (e) { throw Object.assign(new Error(e?.message ?? 'Could not read the repo.'), { status: 400 }); }
  const found = tree.filter(t => t?.type === 'blob' && /\.(md|mdx|markdown|txt)$/i.test(t.path ?? '')).length;
  const picked = gtmBrain.pickRepoFiles(tree, folders);
  const texts = await Promise.all(picked.map(f => fetchBlob(tok, full, f.sha).catch(() => null)));
  const docs = picked.map((f, i) => ({ path: f.path, text: String(texts[i] ?? '') })).filter(d => d.text.trim());
  // The caps and the clean paths are core's: what is returned here is exactly what a run keeps.
  const kept = gtmBrain.keptRepoSource({ name: full, branch: br, paths: folders, docs });
  return { ...kept, found };
}
