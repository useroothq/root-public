// What a company already has written down (GET-1518): the markdown in its connected GitHub repo and the
// links pasted at "Create your Brain" (Notion, Google Docs, any page). The research reads these first,
// next to the website: a doc that already covers a step (the ICP, personas, voice) is that step's draft,
// cited by its own address. Nothing here files anything; the research proposes, the person confirms.
//
// A doc is { url, title, text, kind: 'repo' | 'link', path? }.

/** At most this many pasted links per run. */
export const MAX_LINKS = 5;

const PRIVATE_HOST = /^(localhost|0\.0\.0\.0|.*\.(local|localhost|internal|lan|home|corp)|metadata\.google\.internal)$/i;

/** Is this hostname one the server must never fetch (loopback, private, link-local, metadata)? Pure. */
export function privateHost(host) {
  const h = String(host ?? '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || PRIVATE_HOST.test(h)) return true;
  if (h.includes(':')) return h === '::1' || h === '::' || /^(fc|fd|fe8|fe9|fea|feb)/.test(h) || h.startsWith('::ffff:');
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
}

/**
 * The links a person pasted, as the run keeps them: http(s) only (a bare domain gets https), each once,
 * never a private or local address, at most MAX_LINKS. -> { links, rejected: [{ url, why }] }. Pure.
 */
export function cleanLinks(list) {
  const links = [], rejected = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const s = String(raw ?? '').trim();
    if (!s) continue;
    const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(s) ? s : `https://${s}`;
    let u;
    try { u = new URL(withScheme); } catch { rejected.push({ url: s, why: 'not_a_link' }); continue; }
    if (!['http:', 'https:'].includes(u.protocol)) { rejected.push({ url: s, why: 'not_http' }); continue; }
    if (!u.hostname.includes('.') && !u.hostname.includes(':')) { rejected.push({ url: s, why: 'not_a_link' }); continue; }
    if (privateHost(u.hostname)) { rejected.push({ url: s, why: 'private' }); continue; }
    const url = u.toString();
    if (links.includes(url)) continue;
    if (links.length >= MAX_LINKS) { rejected.push({ url: s, why: 'too_many' }); continue; }
    links.push(url);
  }
  return { links, rejected };
}

/** The address to read a link's text from: a Google doc, deck or sheet through its export. Pure. */
export function linkReadUrl(url) {
  const m = /^https:\/\/docs\.google\.com\/(document|presentation|spreadsheets)\/d\/([\w-]+)/.exec(String(url ?? ''));
  if (!m) return String(url ?? '');
  return `https://docs.google.com/${m[1]}/d/${m[2]}/export?format=${m[1] === 'spreadsheets' ? 'csv' : 'txt'}`;
}

/** A page's HTML (or a plain export) as text. Pure. */
export function pageText(html) {
  return String(html ?? '').replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&#39;|&rsquo;/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
}

const titleTag = (html) => (/<title[^>]*>([^<]{1,200})<\/title>/i.exec(String(html ?? ''))?.[1] ?? '').trim();
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return String(url); } };

/**
 * Read the pasted links as text. `get(url)` -> body text (html or plain). A page with too little text
 * (Notion and other pages that need a browser) is read through `contents(url)` -> { title, text } when
 * the server has one (Exa). A link nothing could read is left out. Each is cited by the link pasted.
 */
export async function readLinks(links, { get, contents = null, maxChars = 12000 } = {}) {
  const out = await Promise.all((links ?? []).map(async (url) => {
    const raw = await Promise.resolve(get?.(linkReadUrl(url))).catch(() => '');
    let text = pageText(raw), title = titleTag(raw);
    if (text.length <= 200 && contents) {
      const c = await Promise.resolve(contents(url)).catch(() => null);
      if (c?.text && String(c.text).trim().length > text.length) { text = String(c.text).trim(); title = c.title || title; }
    }
    if (text.length <= 200) return null;
    return { url, title: title || hostOf(url), text: text.slice(0, maxChars), kind: 'link' };
  }));
  return out.filter(Boolean);
}

/** A repo file's address on GitHub, on the connected branch. Pure. */
export function repoDocUrl(cfg, path) {
  const enc = (s) => String(s).split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${cfg.github_repo}/blob/${enc(cfg.github_branch || 'main')}/${enc(path)}`;
}

/** The repo's markdown (workspace_context_files pulled from it) as docs, each cited by its GitHub address. Pure. */
export function repoDocs(rows, cfg) {
  if (!cfg?.github_repo) return [];
  return (rows ?? []).filter(r => r?.repo_path && String(r.body ?? '').trim())
    .map(r => ({ url: repoDocUrl(cfg, r.repo_path), title: String(r.repo_path).split('/').pop(), text: String(r.body), kind: 'repo', path: r.repo_path }));
}

// ── A repo handed over at onboarding (GET-1543): a read-only source, never the sync connection ──
// The person names a repo, a token and the folders to read. The API reads them once when the research
// starts and the run keeps only what was read ({ name, branch, paths, docs }); the token is never kept.

/** At most this many repo files are read for a run. */
export const MAX_REPO_FILES = 40;
/** At most this many characters per repo file, and in all. */
export const MAX_REPO_FILE_CHARS = 8000;
export const MAX_REPO_CHARS = 120000;
/** A file bigger than this is never fetched (a dump, not a doc). */
export const MAX_REPO_BLOB_BYTES = 300000;

/** The folders to read, as typed (a list, or one comma- or newline-separated string): no leading or
 *  trailing slash, never "..", at most five. None means the whole repo. Pure. */
export function cleanRepoPaths(input) {
  const raw = Array.isArray(input) ? input : String(input ?? '').split(/[,\n]/);
  const out = [];
  for (const r of raw) {
    const p = String(r ?? '').trim().replace(/^\/+|\/+$/g, '');
    if (!p || p.split('/').some(seg => seg === '..' || seg === '.' || !seg)) continue;
    if (!out.includes(p)) out.push(p);
    if (out.length >= 5) break;
  }
  return out;
}

const SKIP_DIR = /(^|\/)(node_modules|vendor|dist|build|\.next|\.git|\.github|coverage)(\/|$)/i;
const READABLE = /\.(md|mdx|markdown|txt)$/i;
const inFolder = (path, folder) => path === folder || path.startsWith(`${folder}/`);
const looksGtm = (path) => Object.values(COVERS).some(re => re.test(path.split('/').pop().replace(READABLE, '').replace(/[-_]/g, ' ')));

/** Which files of a repo tree are read: markdown (and plain text) under the folders, subfolders too
 *  (the whole repo when none), never build or vendor folders; the ones named like GTM docs first, then
 *  the shallowest. At most MAX_REPO_FILES. -> [{ path, sha }]. Pure. */
export function pickRepoFiles(tree, paths, { max = MAX_REPO_FILES } = {}) {
  const folders = cleanRepoPaths(paths);
  const files = (tree ?? []).filter(t => t?.type === 'blob' && READABLE.test(t.path ?? '') && !SKIP_DIR.test(t.path) && !(Number(t.size) > MAX_REPO_BLOB_BYTES)
    && (!folders.length || folders.some(f => inFolder(t.path, f))));
  const depth = (p) => p.split('/').length;
  return files
    .map((t, i) => ({ t, i, gtm: looksGtm(t.path) ? 0 : 1 }))
    .sort((a, b) => a.gtm - b.gtm || depth(a.t.path) - depth(b.t.path) || a.i - b.i)
    .slice(0, max)
    .map(({ t }) => ({ path: t.path, sha: t.sha }));
}

/** What a run read from its repo, as docs cited by their GitHub address. Only a named repo and files
 *  with a clean path and some text. Pure. */
export function repoSourceDocs(repo) {
  if (!repo || typeof repo !== 'object' || !/^[^/\s]+\/[^/\s]+$/.test(String(repo.name ?? ''))) return [];
  const cfg = { github_repo: repo.name, github_branch: repo.branch || 'main' };
  return (Array.isArray(repo.docs) ? repo.docs : [])
    .filter(d => d && typeof d.path === 'string' && cleanRepoPaths([d.path])[0] === d.path && String(d.text ?? '').trim())
    .map(d => ({ url: repoDocUrl(cfg, d.path), title: d.path.split('/').pop(), text: String(d.text).slice(0, MAX_REPO_FILE_CHARS), kind: 'repo', path: d.path }));
}

/** The repo part of a run's sources as it is kept: name, branch, folders and what was read. Never the
 *  token, never more than the caps. Null when there is no repo. Pure. */
export function keptRepoSource(repo) {
  if (!repo || typeof repo !== 'object' || !/^[^/\s]+\/[^/\s]+$/.test(String(repo.name ?? ''))) return null;
  let left = MAX_REPO_CHARS;
  const docs = [];
  for (const d of Array.isArray(repo.docs) ? repo.docs : []) {
    if (docs.length >= MAX_REPO_FILES || left <= 0) break;
    if (!d || typeof d.path !== 'string' || cleanRepoPaths([d.path])[0] !== d.path) continue;
    const text = String(d.text ?? '').slice(0, Math.min(MAX_REPO_FILE_CHARS, left));
    if (!text.trim()) continue;
    docs.push({ path: d.path, text });
    left -= text.length;
  }
  return { name: String(repo.name), branch: String(repo.branch || 'main'), paths: cleanRepoPaths(repo.paths), docs };
}

// What a doc is about, from its title and its first heading.
const COVERS = {
  icp: /\bicp\b|ideal.?customer|target.?(customer|market|account)|who we sell to|segment/i,
  personas: /persona|buyer.?(profile|role)|buying.?committee|decision.?maker/i,
  voice: /\bvoice\b|\btone\b|style.?guide|how we write|writing/i,
  competitors: /competit|battle.?card|\bvs\b|alternative/i,
  positioning: /position|messaging|value.?prop|pitch|one.?pager|narrative|\babout\b/i,
};
// Which covers each step starts from.
const STEP_COVERS = { company: ['positioning'], icp: ['icp', 'personas'], competitors: ['competitors'], voice: ['voice'], stack: ['icp'], signals: ['icp'], keywords: ['positioning'] };
const headOf = (d) => `${d.title ?? ''} ${/^#\s+(.+)$/m.exec(String(d.text ?? ''))?.[1] ?? ''}`;

/** The first doc that covers each topic, or null. Pure. */
export function ownCovers(docs) {
  const out = {};
  for (const [k, re] of Object.entries(COVERS)) out[k] = (docs ?? []).find(d => re.test(headOf(d))) ?? null;
  return out;
}

/** The doc a step drafts from, said on the step while it works ("Starting from your icp.md"), or null. Pure. */
export function ownNote(stepId, docs) {
  if (stepId === 'keywords' || stepId === 'signals' || stepId === 'stack') return null;
  const c = ownCovers(docs);
  const doc = (STEP_COVERS[stepId] ?? []).map(k => c[k]).find(Boolean);
  return doc ? `Starting from your ${doc.title}` : null;
}

/** The docs a step reads: the ones that cover it first, each at most `perDoc`, all within `budget`. Pure. */
export function ownSourcesFor(stepId, docs, { budget = 14000, perDoc = 6000 } = {}) {
  const list = docs ?? [];
  if (!list.length) return [];
  const keys = STEP_COVERS[stepId] ?? [];
  const covers = (d) => keys.some(k => COVERS[k].test(headOf(d)));
  const ordered = [...list.filter(covers), ...list.filter(d => !covers(d))];
  const out = [];
  let left = budget;
  for (const d of ordered) {
    if (left < 400) break;
    const text = String(d.text ?? '').slice(0, Math.min(perDoc, left));
    out.push({ ...d, text });
    left -= text.length;
  }
  return out;
}

/** The sources a run was started with ({ links }), or {} (none, or the migration not applied). */
export async function runSources(db, runId) {
  if (!runId) return {};
  const r = await db.from('brain_setup_runs').select('sources').eq('id', runId).maybeSingle();
  if (r?.error) return {};
  const s = r?.data?.sources;
  return s && typeof s === 'object' && !Array.isArray(s) ? s : {};
}

/**
 * Everything the company has written down for this run: its repo's markdown (the files the context-repo
 * pull brought in, shared with the workspace) and the run's pasted links, read now. -> docs.
 */
export async function loadOwnDocs(db, ws, runId, { get, contents = null } = {}) {
  const [{ data: cfg }, { data: rows }, sources] = await Promise.all([
    db.from('workspace_context_repos').select('github_repo, github_branch').eq('workspace_id', ws).maybeSingle().then(r => r, () => ({ data: null })),
    db.from('workspace_context_files').select('repo_path, title, body, visibility').eq('workspace_id', ws).eq('visibility', 'workspace').limit(200).then(r => r, () => ({ data: [] })),
    runSources(db, runId).catch(() => ({})),
  ]);
  // The repo handed over at onboarding (GET-1543) when the run has one; else the synced repo's own files.
  const own = repoSourceDocs(sources.repo);
  const repo = own.length ? own : cfg ? repoDocs((rows ?? []).filter(r => r.repo_path && !String(r.repo_path).startsWith('brain/')).slice(0, 30), cfg) : [];
  const links = await readLinks(cleanLinks(sources.links).links, { get, contents });
  return [...repo, ...links];
}
