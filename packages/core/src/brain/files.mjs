// The GTM Brain's store (GET-1410): markdown files under brain/, kept in the context files.
//
// STORAGE. A brain file is a row of workspace_context_files with a `path` (brain/competitors/attio.md):
// the same table, versions (workspace_context_file_versions) and visibility as every other context
// file, so there is no second store. What already lived there becomes a brain file in place: the
// About us file is brain/COMPANY.md, each competitor page (folder Competitors) is
// brain/competitors/<name>.md. Every other brain file sits in the folder "GTM Brain" so the Wiki
// leaves it to the brain's own page. The ICP stays the ICP foundation the scorer reads: brain/icp/core.md
// mirrors it, and an accepted change to it is written there too (the `icp` writer, from the API).
//
// THE LAYOUT (GET-1416): top files for what is one document, folders for what there are many of
// (markdown.mjs). migrateLayout moves a workspace from the layout before it, once.
//
// THE ROOT. brain/BRAIN.md is what every agent reads first, like a CLAUDE.md: how the brain is
// organised, the rules for the team, and the map of every file, which this store rewrites whenever a
// file is added, moved or removed. Each member's own instructions are brain/people/<name>.md
// (visibility 'boxes', created by that member, no box: the library's "Only me"): only they and their
// agent read it, not even an admin.
//
// LINKS. Every write parses the file's links (markdown.mjs linksOf) into context_file_links (file ->
// path): the backlinks of a file are the rows pointing at its path. A move rewrites every link to it.
//
// NOTHING CHANGES SILENTLY. Research, customer memory, workflows and agents write SUGGESTED UPDATES
// (brain_proposals): the file as it stands, the change, and the file's next text, so the app shows a
// diff. A person (or their agent, when they say so) accepts or dismisses it; accepting writes the file
// as a new version. An admin's direct write is a version too.
//
// The tables: migration 2026_11_25_brain_files.sql. brain_items and brain_item_versions (GET-1405) are
// read once, by migrateBrain, and never written again.

import { parseDomainMemoryPath } from './domains.mjs';
import {
  BRAIN_PATH, BRAIN_FOLDER, PEOPLE_DIR, FOLDERS, TOP_FILES, isBuiltInFolder, customFolderLabel, COMPANY_PATH, ICP_PATH, GOVERNANCE_PATH, folderKeyOf, isPersonalPath, isTopPath, isBrainPath, normPath, slug, readFile, parseFile, renderFile,
  stripFrontMatter, targetOf, retarget, legacyTarget, applyChange, lineDiff, diffStat, linksOf, rewriteLinks, brainRootText, withBrainMap, personalText, evidenceSummary,
  kindOfPath, mergeFileText, topFileOf, splitSections, joinSections, blocksOf, MARKET_PATH, VALUE_PROP_PATH,
} from './markdown.mjs';
import {
  classifyBrainPath, revisionOf, normalizeApprovalPolicy, renderApprovalPolicy, loadApprovalPolicy,
  eligibleReviewers, resolveApprovalRule, supersedeApprovals, activeApprovalsFor,
  DOCUMENTED_BRAIN_MIGRATIONS, requiresProposalForWrite,
} from './governance.mjs';
import { cleanEvidence, mergeEvidence, hasEvidence } from './sections.mjs';
import { COMPETITOR_FOLDER, isNotCompetitor } from '../context/selfPages.mjs';
import { recordContextVersion } from '../context/library.mjs';
import { objectionPlaybookOrLegacy } from '../services/objections.mjs';
import { brainWritten } from './sync.mjs';
import { MATCH_FOLDERS, matchEntry, candidateEntry, findMatch, addToMatch, judgeFor } from './match.mjs';
import { mergeClusterText, dedupeRelated } from './merge.mjs';

export class BrainError extends Error {
  constructor(code, status = 400) { super(code); this.code = code; this.status = status; }
}

const FILE_COLS = 'id, workspace_id, brain_id, shared_source_file_id, title, kind, body, folder, visibility, path, created_by, updated_by, shared_user_ids, created_at, updated_at';
const PROPOSAL_COLS = 'id, workspace_id, brain_id, section, key, path, item_id, kind, title, body, base_body, changes, fields, evidence, reason, origin, status, base_version, created_by, created_by_kind, decided_by, decided_at, created_at, updated_at';
const NOT_READY = new Set(['42P01', 'PGRST205', '42703', 'PGRST204']);
const notReady = (e) => NOT_READY.has(e?.code) || /(context_file_links|brain_proposals|\bpath\b|base_body|changes)/.test(String(e?.message ?? '')) && /does not exist|schema cache|column/.test(String(e?.message ?? ''));
const now = () => new Date().toISOString();
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };

/** A query's rows, or the error thrown: a missing column or table is "brain_not_ready" (503). */
async function rows(q) {
  const r = await q;
  if (r?.error) { if (notReady(r.error)) throw new BrainError('brain_not_ready', 503); throw new Error(r.error.message ?? String(r.error)); }
  return r?.data ?? [];
}
const first = async (q) => (await rows(q))[0] ?? null;
const one = async (q) => { const d = await rows(q); return Array.isArray(d) ? d[0] ?? null : d; };

/** Who did it: { userId, kind: person | agent | system | repo, name }. `repo`: an edit read from the workspace's git repo (GET-1415). */
const actorOf = (a) => ({ userId: a?.userId ?? null, kind: ['person', 'agent', 'system', 'repo'].includes(a?.kind) ? a.kind : 'person', name: a?.name ?? null, via: a?.via ?? null });
/**
 * Who a version is by. A person's own agent (their Claude or Codex on the MCP server, GET-1525) writes
 * as that person, so the changelog names them, not Root. Root's own writes stay Root:
 * research on our models, learning, tidy (kind 'system'), and the brain section a Play writes
 * (via 'workflow'), which Root runs on a schedule. Pure.
 */
export function authorOf(a, changelog, extra = {}) {
  const asPerson = a.kind === 'person' || (a.kind === 'agent' && !!a.userId && a.via !== 'workflow');
  return { kind: asPerson ? 'person' : a.kind === 'repo' ? 'repo' : 'root', userId: a.userId, name: a.kind === 'agent' && asPerson ? null : a.name, changelog: changelog ? clip(changelog, 200) : null, ...extra };
}

/** Scope a query to a specific brain when brainId is provided. Secondary brains filter strictly in SQL; default brain also matches legacy brain_id IS NULL rows. */
function scopeBrain(q, brainId = null, isDefaultBrain = true) {
  if (!brainId || isDefaultBrain !== false) return q;
  return q.eq('brain_id', brainId);
}
function matchesBrain(row, brainId = null, isDefaultBrain = true) {
  if (!brainId) return true;
  if (isDefaultBrain === false) return row?.brain_id === brainId;
  return row?.brain_id == null || row?.brain_id === brainId;
}

/** Hydrate any rows that mount another brain's file via shared_source_file_id. */
async function hydrateSharedRows(db, ws, list) {
  const sourceIds = [...new Set((list ?? []).map((r) => r?.shared_source_file_id).filter(Boolean))];
  if (!sourceIds.length) return list;
  const sources = await rows(
    db.from('workspace_context_files').select('id, body, title, updated_at').eq('workspace_id', ws).in('id', sourceIds),
  ).catch(() => []);
  const byId = new Map(sources.map((s) => [s.id, s]));
  return list.map((r) => {
    const src = r?.shared_source_file_id ? byId.get(r.shared_source_file_id) : null;
    return src ? { ...r, body: src.body ?? r.body, updated_at: src.updated_at ?? r.updated_at } : r;
  });
}

// ── Reading ─────────────────────────────────────────────────────────────────

/** Every brain file row of the workspace (or one brain), path order. */
async function allRows(db, ws, { brainId = null, isDefaultBrain = true } = {}) {
  const q = scopeBrain(
    db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).not('path', 'is', null),
    brainId,
    isDefaultBrain,
  ).limit(5000);
  const raw = (await rows(q)).filter((r) => matchesBrain(r, brainId, isDefaultBrain));
  const list = await hydrateSharedRows(db, ws, raw);
  return list.filter(f => String(f.path ?? '').startsWith('brain/')).sort((a, b) => String(a.path).localeCompare(String(b.path)));
}

/** May this viewer read the file? Personal files and private ('boxes') skills are their creator's alone. */
export function canRead(file, viewer = {}) {
  if (!file) return false;
  // A personal file (brain/people/*) or private skill (visibility 'boxes') is its creator's alone.
  if (isPersonalPath(file.path) || file.visibility === 'boxes' || file.visibility === 'personal') {
    return !!viewer.userId && file.created_by === viewer.userId;
  }
  return true;
}

/** A row as the brain reads it: the parsed file plus the row's id, dates and who sees it. Pure. */
export function fileOf(row) {
  const f = readFile(row.path, row.body ?? '');
  const gone = f.status === 'archived' || (folderKeyOf(row.path) === 'competitors' && isNotCompetitor(row.body));
  return {
    id: row.id, path: row.path, folder: f.folder, name: row.path.split('/').pop(), kind: f.kind, title: f.title || row.title,
    status: gone ? 'archived' : f.status ?? 'hypothesis', updated: f.updated, updated_at: row.updated_at, created_at: row.created_at,
    personal: isPersonalPath(row.path), body: row.body ?? '', content: f.content, fields: f.fields, evidence: f.evidence,
    evidence_line: evidenceSummary(f.evidence), ...(f.blocks ? { blocks: f.blocks } : {}), links: f.links.map(({ path, label }) => ({ path, label })),
    ...(row.brain_id ? { brain_id: row.brain_id } : {}),
    ...(row.shared_source_file_id ? { shared_source_file_id: row.shared_source_file_id, shared: true } : {}),
    linked_source: row.kind === 'about' ? 'company_page' : row.path === ICP_PATH ? 'icp' : row.folder === COMPETITOR_FOLDER ? 'competitor_page' : null,
  };
}

/** The files a viewer may read, live ones only unless `archived`. */
export async function listFiles(db, ws, viewer = {}, { folder = null, archived: withArchived = false, brainId = null, isDefaultBrain = true } = {}) {
  const list = (await allRows(db, ws, { brainId, isDefaultBrain })).filter(r => canRead(r, viewer)).map(fileOf);
  return list.filter(f => (withArchived || f.status !== 'archived') && (!folder || f.folder === folder));
}

// A signal carries its type (hiring, tech_stack), so the map can group them (GET-1504).
const signalType = (folder, fields) => (folder === 'signals' && typeof fields?.type === 'string' && fields.type ? { type: fields.type } : {});
const rowOf = (x, props) => ({ id: x.id, path: x.path, name: x.name, title: x.title, status: x.status, updated_at: x.updated_at, proposed: props.filter(p => p.path === x.path).length, ...(x.pending ? { pending: true } : {}), ...signalType(x.folder, x.fields) });

/** The folders with their file counts and open suggested updates, in reading order. */
export async function listFolders(db, ws, viewer = {}, { brainId = null, isDefaultBrain = true } = {}) {
  return (await listTree(db, ws, viewer, { brainId, isDefaultBrain })).folders;
}

/**
 * Our folders, then any the team's agent started (GET-1472), by name. Archive is left out
 * (GET-1496): it is where tidy-up puts a file, not a folder anyone browses. Its files stay on
 * disk and stay searchable; they just do not sit in the panel's tree. Pure.
 */
const HIDDEN_FOLDERS = new Set(['archive']);
export function withCustomFolders(keys) {
  const custom = [...new Set(keys.filter(k => k && !isBuiltInFolder(k) && !HIDDEN_FOLDERS.has(String(k).trim().toLowerCase())))].sort();
  return [...FOLDERS, ...custom.map(key => ({ key, label: customFolderLabel(key), about: null, custom: true }))];
}

/**
 * The brain as the panel shows it: { files, folders }. `files`: the top files (COMPANY.md, ...,
 * MARKET.md, then any other), each with its open suggestions; `folders`: icp, personas, competitors,
 * objections with their files. Never BRAIN.md or anyone's own file.
 */
export async function listTree(db, ws, viewer = {}, { brainId = null, isDefaultBrain = true } = {}) {
  const [files, props] = await Promise.all([
    listFiles(db, ws, viewer, { brainId, isDefaultBrain }),
    listProposals(db, ws, { brainId, isDefaultBrain }).catch(() => []),
  ]);
  const order = (p) => { const i = TOP_FILES.findIndex(f => f.path === p); return i < 0 ? TOP_FILES.length : i; };
  const top = files.filter(x => isTopPath(x.path)).sort((a, b) => order(a.path) - order(b.path) || a.path.localeCompare(b.path));
  // A top file with a suggestion waiting but no file yet still shows, so its dot can be seen.
  for (const t of TOP_FILES) if (!top.some(x => x.path === t.path) && props.some(p => p.path === t.path)) top.push({ id: null, path: t.path, name: t.name, title: t.title, status: 'hypothesis', updated_at: null, pending: true });
  return {
    // A top file's `## ` sections ride along (the graph draws them as its dots).
    files: top.sort((a, b) => order(a.path) - order(b.path)).map(x => ({ ...rowOf(x, props), sections: x.content ? splitSections(x.content).sections.map(sec => sec.heading).filter(h => !/^(related|evidence)$/i.test(h)).slice(0, 12) : [] })),
    folders: withCustomFolders([...files.map(x => x.folder), ...props.map(p => folderKeyOf(p.path))]).map(f => ({
      key: f.key, label: f.label, ...(f.custom ? { custom: true } : {}),
      count: files.filter(x => x.folder === f.key).length,
      proposed: props.filter(p => folderKeyOf(p.path) === f.key).length,
      // A new file that is only a suggestion yet is listed too (pending, no id), so it can be opened
      // and decided (GET-1425); `count` stays the files that exist.
      files: [...files.filter(x => x.folder === f.key).map(x => rowOf(x, props)),
        ...props.filter(p => folderKeyOf(p.path) === f.key && !files.some(x => x.path === p.path) && (!isPersonalPath(p.path) || p.created_by === viewer.userId))
          .filter((p, i, all) => all.findIndex(o => o.path === p.path) === i)
          .map(p => { const r = readFile(p.path, p.body ?? ''); return { id: null, path: p.path, name: p.path.split('/').pop(), title: r.title || p.title, status: 'hypothesis', updated_at: p.updated_at ?? null, proposed: 1, pending: true, ...signalType(f.key, r.fields) }; })]
        .sort((a, b) => a.path.localeCompare(b.path)),
    })),
  };
}

/**
 * The links between the team's files, for the graph: [{ from, to }] by path, both ends live files
 * the viewer reads (BRAIN.md's map and anyone's own file left out).
 */
export async function brainLinks(db, ws, viewer = {}, { brainId = null, isDefaultBrain = true } = {}) {
  const files = (await listFiles(db, ws, viewer, { brainId, isDefaultBrain })).filter(f => f.path !== BRAIN_PATH && !f.personal);
  const byId = new Map(files.map(f => [f.id, f.path]));
  const there = new Set(files.map(f => f.path));
  let edges = [];
  try { edges = await rows(db.from('context_file_links').select('from_file_id, to_path').eq('workspace_id', ws).limit(5000)); }
  catch (e) { if (e?.code !== 'brain_not_ready') throw e; }
  const out = [], seen = new Set();
  for (const e of edges) {
    const from = byId.get(e.from_file_id);
    if (!from || !there.has(e.to_path) || from === e.to_path) continue;
    const k = [from, e.to_path].sort().join('|');
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ from, to: e.to_path });
  }
  return out;
}

/** The files linking to `path`: [{ id, path, title, label }]. Only files the viewer may read. */
export async function backlinksOf(db, ws, path, viewer = {}, { brainId = null, isDefaultBrain = true } = {}) {
  let edges;
  try { edges = await rows(db.from('context_file_links').select('from_file_id, to_path, label').eq('workspace_id', ws).eq('to_path', path).limit(500)); }
  catch (e) { if (e?.code === 'brain_not_ready') return []; throw e; }
  if (!edges.length) return [];
  const ids = [...new Set(edges.map(e => e.from_file_id))];
  const from = await rows(scopeBrain(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).in('id', ids), brainId, isDefaultBrain));
  // BRAIN.md links every file (its map): that is no relationship, so it is left out.
  return from.filter(r => r.path && r.path !== BRAIN_PATH && !isPersonalPath(r.path) && canRead(r, viewer)).map(r => ({ id: r.id, path: r.path, title: fileOf(r).title, label: edges.find(e => e.from_file_id === r.id)?.label ?? null }))
    .sort((a, b) => a.path.localeCompare(b.path));
}

/** A file's versions, newest first. */
export async function versionsOf(db, ws, fileId, { limit = 50 } = {}) {
  try {
    return await rows(db.from('workspace_context_file_versions').select('id, title, body, author_kind, author_user_id, author_name, changelog, created_at')
      .eq('workspace_id', ws).eq('file_id', fileId).order('created_at', { ascending: false }).limit(limit));
  } catch { return []; }
}

/**
 * One file by path or id, with its links (each saying whether the file exists), backlinks and
 * versions, or null when there is none or the viewer may not read it.
 */
export async function getFile(db, ws, ref, viewer = {}, { versions = true, brainId = null, isDefaultBrain = true } = {}) {
  const isPath = String(ref ?? '').includes('/') || /\.md$/i.test(String(ref ?? ''));
  // A path from before GET-1416 opens the file it lives in now.
  const path = isPath ? (legacyTarget(ref)?.path ?? normPath(ref)) : null;
  if (isPath && !path) throw new BrainError('invalid_path');
  let q = db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq(isPath ? 'path' : 'id', isPath ? path : ref);
  if (isPath && brainId) q = scopeBrain(q, brainId, isDefaultBrain);
  const rawList = await rows(q.limit(isPath && brainId && isDefaultBrain !== false ? 20 : 1));
  const rawRow = (isPath && brainId ? rawList.find((r) => matchesBrain(r, brainId, isDefaultBrain)) : rawList[0]) ?? null;
  if (!rawRow || !rawRow.path || !canRead(rawRow, viewer)) return null;
  const [row] = await hydrateSharedRows(db, ws, [rawRow]);
  const f = fileOf(row);
  const all = await allRows(db, ws, { brainId, isDefaultBrain });
  const there = new Set(all.map(r => r.path));
  const versionFileId = row.shared_source_file_id ?? row.id;
  const [back, vers] = await Promise.all([
    backlinksOf(db, ws, row.path, viewer, { brainId, isDefaultBrain }),
    versions ? versionsOf(db, ws, versionFileId) : [],
  ]);
  return { ...f, links: f.links.map(l => ({ ...l, exists: there.has(l.path) })), backlinks: back, version: vers.length || 1, ...(versions ? { versions: vers } : {}) };
}

/**
 * A file that is only a suggestion so far (a new file nobody has accepted yet), as the page opens it:
 * no id, no text, `pending`, the suggestion in `proposals` (GET-1425: such a file used to answer 404 and
 * its page never left "Loading…"). Null when there is no open suggestion at that path.
 */
export async function suggestedFile(db, ws, ref, viewer = {}, { brainId = null, isDefaultBrain = true } = {}) {
  const raw = String(ref ?? '');
  if (!raw.includes('/') && !/\.md$/i.test(raw)) return null;
  const path = legacyTarget(raw)?.path ?? normPath(raw);
  if (!path || !isBrainPath(path)) return null;
  const [p] = await listProposals(db, ws, { path, viewer, limit: 1, brainId, isDefaultBrain });
  if (!p) return null;
  const f = readFile(path, p.body ?? '');
  return {
    id: null, pending: true, path, folder: f.folder, name: path.split('/').pop(), kind: f.kind, title: f.title || p.title, status: 'hypothesis',
    updated: null, updated_at: null, created_at: p.created_at ?? null, personal: isPersonalPath(path), body: '', content: '', fields: {}, evidence: {}, evidence_line: null,
    links: [], backlinks: [], version: 0, versions: [], linked_source: null,
  };
}

const WORD = /[a-z0-9][a-z0-9'-]{2,}/g;
/** The files that say it, best first: every word of the query in the path, title or text. */
export async function searchFiles(db, ws, q, viewer = {}, { limit = 20, brainId = null, isDefaultBrain = true } = {}) {
  const words = [...new Set(String(q ?? '').toLowerCase().match(WORD) ?? [])].slice(0, 8);
  if (!words.length) return [];
  const out = [];
  for (const f of await listFiles(db, ws, viewer, { brainId, isDefaultBrain })) {
    const head = `${f.path} ${f.title}`.toLowerCase();
    const hay = `${head}\n${f.content.toLowerCase()}`;
    if (!words.every(w => hay.includes(w))) continue;
    const score = words.reduce((n, w) => n + (head.includes(w) ? 3 : 0) + (hay.split(w).length - 1), 0);
    const at = f.content.toLowerCase().indexOf(words[0]);
    out.push({ ...f, score, snippet: at >= 0 ? f.content.slice(Math.max(0, at - 80), at + 160).replace(/\s+/g, ' ').trim() : null });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, limit);
}

/**
 * What changed lately in the files the viewer reads, newest first: [{ file_id, path, title, note,
 * author_kind, author, created_at }] (a file's versions, named by their change note).
 */
export async function recentChanges(db, ws, viewer = {}, { limit = 30, brainId = null, isDefaultBrain = true } = {}) {
  // The feed is the team's: no one's own instructions, and not the map keeping itself current.
  const files = (await allRows(db, ws, { brainId, isDefaultBrain })).filter(r => canRead(r, viewer) && !isPersonalPath(r.path));
  if (!files.length) return [];
  const byId = new Map(files.map(r => [r.id, r]));
  const ids = [...byId.keys()];
  const vers = [];
  for (let i = 0; i < ids.length; i += 200) {
    try {
      vers.push(...await rows(db.from('workspace_context_file_versions').select('id, file_id, title, changelog, author_kind, author_user_id, author_name, created_at')
        .eq('workspace_id', ws).in('file_id', ids.slice(i, i + 200)).order('created_at', { ascending: false }).limit(limit)));
    } catch { /* no versions table */ }
  }
  const users = [...new Set(vers.map(v => v.author_user_id).filter(Boolean))];
  const names = new Map();
  if (users.length) for (const u of await rows(db.from('users').select('id, name, email').in('id', users)).catch(() => [])) names.set(u.id, u.name || u.email);
  return vers.filter(v => v.changelog !== 'Map updated').sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).slice(0, limit).map(v => {
    const r = byId.get(v.file_id);
    return { id: v.id, file_id: v.file_id, path: r.path, title: fileOf(r).title, note: v.changelog ?? null, author_kind: v.author_kind,
      author: v.author_kind === 'root' ? 'Root' : names.get(v.author_user_id) ?? v.author_name ?? 'Someone', created_at: v.created_at };
  });
}

/**
 * The brain's changelog (GET-1423): every version of the files the viewer reads, newest first, with
 * what it changed. Each row is a recentChanges row plus { added, removed } (non-blank lines against
 * the version before it), created (the file's first version) and, for an accepted suggestion, its
 * origin and evidence counts (proposal: { origin, counts }). Not BRAIN.md, no one's own instructions,
 * not the map keeping itself current; records and account memory are never in it.
 */
const RUN_GAP_MS = 10 * 60_000;
/**
 * Versions, newest first, grouped into runs (GET-1465): the same file, the same author, each within
 * ten minutes of the next. Each run is { top (newest), first (oldest), count }. Pure.
 */
export function groupVersions(vers) {
  const out = [];
  const open = new Map();
  for (const v of vers) {
    const key = `${v.file_id}|${v.author_kind}|${v.author_user_id ?? ''}`;
    const g = open.get(key);
    if (g && Date.parse(g.first.created_at) - Date.parse(v.created_at) <= RUN_GAP_MS) { g.first = v; g.count += 1; continue; }
    const n = { top: v, first: v, count: 1 };
    open.set(key, n); out.push(n);
  }
  return out;
}

export async function brainChangelog(db, ws, viewer = {}, { limit = 100, brainId = null, isDefaultBrain = true } = {}) {
  const files = (await allRows(db, ws, { brainId, isDefaultBrain })).filter(r => canRead(r, viewer) && !isPersonalPath(r.path) && r.path !== BRAIN_PATH);
  if (!files.length) return [];
  const byId = new Map(files.map(r => [r.id, r]));
  const ids = [...byId.keys()];
  const COLS = 'id, file_id, title, body, changelog, author_kind, author_user_id, author_name, created_at';
  // based_on (which suggestion a version came from) is read when the column is there.
  const read = async (q) => { try { return await rows(q(`${COLS}, based_on`)); } catch { try { return await rows(q(COLS)); } catch { return []; } } };
  const newest = (a, b) => String(b.created_at).localeCompare(String(a.created_at));
  const vers = [];
  for (let i = 0; i < ids.length; i += 200) {
    vers.push(...await read((cols) => db.from('workspace_context_file_versions').select(cols).eq('workspace_id', ws).in('file_id', ids.slice(i, i + 200)).order('created_at', { ascending: false }).limit(limit * 5 + 20)));
  }
  // One row per run of edits (GET-1465): a file's versions by the same author within minutes of each
  // other are one change, so the setup research saving 20 items into MARKET.md is one row.
  const runs = groupVersions(vers.filter(v => v.changelog !== 'Map updated').sort(newest)).slice(0, limit);
  const page = runs.map(g => g.top);
  // The version before each one, from that file's own versions.
  const history = new Map();
  await Promise.all([...new Set(page.map(v => v.file_id))].map(async (fid) => {
    history.set(fid, (await read((cols) => db.from('workspace_context_file_versions').select(cols).eq('workspace_id', ws).eq('file_id', fid).order('created_at', { ascending: false }).limit(200))).sort(newest));
  }));
  const firstOf = new Map(runs.map(g => [g.top.id, g.first]));
  const before = (v) => { const f = firstOf.get(v.id) ?? v; return (history.get(v.file_id) ?? []).find(x => x.id !== f.id && String(x.created_at) < String(f.created_at)) ?? null; };
  const countOf = new Map(runs.map(g => [g.top.id, g.count]));
  const users = [...new Set([
    ...page.map(v => v.author_user_id),
    ...page.flatMap(v => {
      const ap = v.based_on?.approval;
      if (!ap) return [];
      return [ap.reviewer_id, ap.author?.user_id, ...(Array.isArray(ap.reviewers) ? ap.reviewers.map(x => x?.user_id) : [])];
    }),
  ].filter(Boolean))];
  const names = new Map();
  if (users.length) for (const u of await rows(db.from('users').select('id, name, email').in('id', users)).catch(() => [])) names.set(u.id, u.name || u.email);
  const pids = [...new Set(page.map(v => v.based_on?.proposal_id).filter(Boolean))];
  const props = new Map();
  if (pids.length) for (const p of await rows(db.from('brain_proposals').select('id, origin, evidence').in('id', pids)).catch(() => [])) props.set(p.id, p);
  return page.map(v => {
    const r = byId.get(v.file_id);
    const prev = before(v);
    const diff = lineDiff(prev?.body ?? '', v.body ?? '', { context: 0 }).filter(d => d.op !== '…' && String(d.text).trim());
    const p = v.based_on?.proposal_id ? props.get(v.based_on.proposal_id) : null;
    const ap = v.based_on?.approval ?? null;
    const approval = ap ? {
      rule: ap.rule ?? null,
      mode: ap.mode ?? null,
      revision: ap.revision ?? null,
      reviewer_id: ap.reviewer_id ?? null,
      reviewer_name: ap.reviewer_id ? (names.get(ap.reviewer_id) ?? 'Someone') : null,
      author_id: ap.author?.user_id ?? null,
      author_name: ap.author?.user_id ? (names.get(ap.author.user_id) ?? 'Someone') : null,
      author_kind: ap.author?.kind ?? null,
      reviewers: Array.isArray(ap.reviewers)
        ? ap.reviewers.map((x) => ({
            user_id: x.user_id ?? null,
            name: x.user_id ? (names.get(x.user_id) ?? 'Someone') : 'Someone',
            approved_at: x.approved_at ?? null,
          }))
        : [],
      owner_exception: !!ap.owner_exception,
      actor_kind: ap.actor_kind ?? null,
      auto_accepted: !!ap.auto_accepted,
      unreviewed: !!ap.unreviewed,
    } : null;
    const migration = v.based_on?.migration ?? null;
    const repoCommit = v.based_on?.repo_commit ?? null;
    return {
      id: v.id, file_id: v.file_id, path: r.path, title: fileOf(r).title, author_kind: v.author_kind,
      note: (countOf.get(v.id) ?? 1) > 1 && /^From setup research/.test(v.changelog ?? '') ? `From setup research: ${countOf.get(v.id)} changes` : v.changelog ?? null,
      edits: countOf.get(v.id) ?? 1,
      author: v.author_kind === 'root' ? 'Root' : names.get(v.author_user_id) ?? v.author_name ?? (v.author_kind === 'repo' ? 'Git' : 'Someone'),
      created_at: v.created_at, added: diff.filter(d => d.op === '+').length, removed: diff.filter(d => d.op === '-').length, created: !prev,
      proposal: p ? { origin: p.origin ?? 'agent', counts: cleanEvidence(p.evidence ?? {}).counts ?? {} } : null,
      approval,
      ...(migration ? { migration } : {}),
      ...(repoCommit ? { repo_commit: repoCommit } : {}),
      // The version that archived the file, and whether it is still archived: the changelog offers Restore (GET-1744).
      archived: parseFile(v.body ?? '').meta.status === 'archived' && parseFile(prev?.body ?? '').meta.status !== 'archived',
      file_archived: fileOf(r).status === 'archived',
    };
  });
}

/** The brain as text for an agent: BRAIN.md, then each folder's files (title, path, a line). */
export async function brainDigest(db, ws, viewer = {}, { chars = 200, brainId = null, isDefaultBrain = true } = {}) {
  const files = await listFiles(db, ws, viewer, { brainId, isDefaultBrain });
  const root = files.find(f => f.path === BRAIN_PATH);
  const out = [];
  if (root) out.push(stripFrontMatter(root.body).trim());
  const line = (f) => { const t = f.content.replace(/^#\s+.+$/m, '').replace(/\s+/g, ' ').trim(); return `- ${f.title} [${f.path}]${f.evidence_line ? ` (${f.evidence_line})` : ''}${t ? `: ${t.slice(0, chars)}${t.length > chars ? '…' : ''}` : ''}`; };
  const top = files.filter(f => isTopPath(f.path));
  out.push(`\n## Files (${top.length})`);
  out.push(top.length ? top.map(line).join('\n') : '(none yet)');
  for (const folder of withCustomFolders(files.map(f => f.folder))) {
    const fs = files.filter(f => f.folder === folder.key);
    out.push(`\n## ${folder.label} (${fs.length})`);
    if (!fs.length) { out.push('(empty)'); continue; }
    for (const f of fs) {
      const line = f.content.replace(/^#\s+.+$/m, '').replace(/\s+/g, ' ').trim();
      out.push(`- ${f.title} [${f.path}]${f.evidence_line ? ` (${f.evidence_line})` : ''}${line ? `: ${line.slice(0, chars)}${line.length > chars ? '…' : ''}` : ''}`);
    }
  }
  return out.join('\n');
}

// ── Writing ─────────────────────────────────────────────────────────────────

/** The workspace's owner (or first admin): who a file the system creates is created by. */
async function ownerOf(db, ws) {
  const seats = await rows(db.from('workspace_members').select('user_id, role').eq('workspace_id', ws).limit(500)).catch(() => []);
  const rank = (r) => ({ owner: 0, founder: 0, admin: 1 }[String(r ?? '').toLowerCase()] ?? 2);
  const seat = seats.sort((a, b) => rank(a.role) - rank(b.role))[0]?.user_id;
  if (seat) return seat;
  // No seat to name (an old or self-hosted workspace): whoever wrote its first context file.
  const f = await rows(db.from('workspace_context_files').select('created_by, created_at').eq('workspace_id', ws).order('created_at', { ascending: true }).limit(1)).catch(() => []);
  return f[0]?.created_by ?? null;
}

/** Parse the file's links into context_file_links: its edges, replaced. Best effort on a missing table. */
export async function indexLinks(db, ws, row) {
  const edges = linksOf(row.path, row.body ?? '');
  try {
    await rows(db.from('context_file_links').delete().eq('workspace_id', ws).eq('from_file_id', row.id));
    if (edges.length) await rows(db.from('context_file_links').insert(edges.map(e => ({ workspace_id: ws, from_file_id: row.id, to_path: e.path, label: e.label }))));
  } catch (e) { if (e?.code !== 'brain_not_ready') throw e; }
  return edges.length;
}

/** BRAIN.md's "Where the rest lives", rewritten from the shared files there are (never private/personal files). */
export async function refreshBrainMap(db, ws, actor = { kind: 'system' }, { brainId = null, isDefaultBrain = true } = {}) {
  const all = (await allRows(db, ws, { brainId, isDefaultBrain }))
    .filter(r => !isPersonalPath(r.path) && r.visibility !== 'boxes' && r.visibility !== 'personal')
    .map(fileOf)
    .filter(f => f.status !== 'archived');
  const root = all.find(f => f.path === BRAIN_PATH);
  if (!root) return null;
  const next = withBrainMap(root.body, all);
  if (next === root.body) return null;
  return writeRow(db, ws, { id: root.id, path: BRAIN_PATH, body: next }, actorOf(actor), { note: 'Map updated', map: false, before: root.body, brainId, isDefaultBrain });
}

/**
 * Insert or update one row, record its version, index its links, keep the map current, and announce
 * the write (sync.mjs: the connected repo commits it). `before`: the text it had, when the caller read
 * it; `evidence` and `accepted`: what an accepted suggestion stood on, for the commit message.
 */
async function writeRow(db, ws, { id = null, path, body, title = null }, a, { note = null, proposalId = null, approval = null, migration = null, repoCommit = null, editSessionId = null, map = true, kind = null, folder = null, visibility = null, sharedWith = null, before = undefined, evidence = null, accepted = false, brainId = null, isDefaultBrain = true } = {}) {
  const t = clip(title ?? readFile(path, body).title ?? path.split('/').pop(), 200) || path.split('/').pop();
  let row;
  if (id && before === undefined) before = (await first(db.from('workspace_context_files').select('body').eq('workspace_id', ws).eq('id', id).limit(1)).catch(() => null))?.body ?? '';
  if (id) {
    row = await one(db.from('workspace_context_files').update({ body, title: t, updated_by: a.userId, updated_at: now() }).eq('workspace_id', ws).eq('id', id).select(FILE_COLS));
  } else {
    const by = a.userId ?? await ownerOf(db, ws);
    if (!by) throw new BrainError('no_owner', 409);
    row = await one(db.from('workspace_context_files').insert({
      workspace_id: ws, path, title: t, body, kind: kind ?? 'reference', folder: folder ?? BRAIN_FOLDER, visibility: visibility ?? 'workspace',
      ...(brainId ? { brain_id: brainId } : {}),
      ...(sharedWith ? { shared_user_ids: sharedWith } : {}), created_by: by, updated_by: by,
    }).select(FILE_COLS));
  }
  if (!row) throw new BrainError('not_found', 404);
  const basedOn = proposalId || approval || migration || repoCommit || editSessionId
    ? {
        ...(proposalId ? { proposal_id: proposalId } : {}),
        ...(approval ? { approval } : {}),
        ...(migration ? { migration } : {}),
        ...(repoCommit ? { repo_commit: repoCommit } : {}),
        ...(editSessionId ? { edit_session_id: editSessionId } : {}),
      }
    : null;
  await recordContextVersion(db, ws, row, authorOf(a, note, basedOn ? { basedOn, ...(editSessionId ? { editSessionId } : {}) } : {}));
  await indexLinks(db, ws, row);
  await brainWritten(db, ws, { file: row, path: row.path ?? path, before: before ?? '', after: body, actor: a, note, evidence, accepted, proposalId, approval });
  if (map && !id && !isPersonalPath(path) && visibility !== 'boxes' && visibility !== 'personal' && path !== BRAIN_PATH) await refreshBrainMap(db, ws, { kind: 'system' }, { brainId: row.brain_id ?? brainId, isDefaultBrain });
  return row;
}

/** Where a new file at this path is kept: the About us file and competitor pages keep their places. */
async function placeFor(db, ws, path, { isDefaultBrain = true } = {}) {
  if (path === COMPANY_PATH && isDefaultBrain !== false) {
    const about = await first(db.from('workspace_context_files').select('id, path').eq('workspace_id', ws).eq('kind', 'about').limit(1)).catch(() => null);
    return about && !about.path ? { adopt: about.id } : about ? {} : { kind: 'about' };
  }
  if (folderKeyOf(path) === 'competitors') return { folder: COMPETITOR_FOLDER };
  return {};
}

/**
 * Write a file's whole text (an admin's edit, an accepted suggestion, the migration). The ICP's text
 * goes to the ICP foundation too (`writers.icp`). -> the file row.
 */
export async function writeFile(db, ws, { path, text, title = null }, actor, { writers = {}, note = null, proposalId = null, approval = null, migration = null, repoCommit = null, editSessionId = null, visibility = null, evidence = null, accepted = false, brainId = null, isDefaultBrain = true } = {}) {
  const raw = normPath(path);
  // An old path that moved whole is written where it lives now; one merged into a section is not a file any more.
  const old = raw ? legacyTarget(raw) : null;
  if (old?.section) throw new BrainError('moved', 409);
  const p = old?.path ?? raw;
  if (!p || !isBrainPath(p)) throw new BrainError('invalid_path');
  const body = String(text ?? '').replace(/\r\n/g, '\n');
  if (Buffer.byteLength(body) > 262_000) throw new BrainError('too_long');
  const a = actorOf(actor);
  const curCandidates = await rows(scopeBrain(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', p), brainId, isDefaultBrain).limit(brainId && isDefaultBrain !== false ? 20 : 1));
  const curRaw = curCandidates.find((r) => matchesBrain(r, brainId, isDefaultBrain)) ?? null;
  const cur = curRaw ? (await hydrateSharedRows(db, ws, [curRaw]))[0] : null;
  if (cur && cur.body === body && (!title || title === cur.title)) return cur;
  const targetId = cur?.shared_source_file_id ?? cur?.id ?? null;
  const isSharedIcp = p === ICP_PATH && (isDefaultBrain !== false || Boolean(cur?.shared_source_file_id));
  let icpChanged = false;
  if (isSharedIcp) {
    const prose = stripFrontMatter(body).trim();
    if (prose && prose !== stripFrontMatter(cur?.body ?? '').trim()) {
      if (typeof writers.icp !== 'function') throw new BrainError('icp_writer_missing', 500);
      await writers.icp(prose, a);
      icpChanged = true;
    }
  } else if (isDefaultBrain !== false && isSegmentPath(p) && stripFrontMatter(body).trim() !== stripFrontMatter(cur?.body ?? '').trim()) {
    // A segment of the ICP changed: the scorecard is built per segment (GET-1551), so it follows too.
    icpChanged = true;
  }
  // AFTER the ICP file is saved (GET-1531): what follows from it (the scorecard rebuilt from the new
  // text) runs only once the file holds that text. writers.icp runs before the save, so anything that
  // re-reads the file from there would read the old ICP. Not awaited: the save never waits on it.
  const after = (row) => { if (icpChanged && typeof writers.afterIcp === 'function') Promise.resolve().then(() => writers.afterIcp(a)).catch(() => {}); return row; };
  const sync = { evidence, accepted, approval, migration, repoCommit, editSessionId, brainId, isDefaultBrain, ...(visibility ? { visibility } : {}) };
  if (targetId) return after(await writeRow(db, ws, { id: targetId, path: p, body, title }, a, { note: note ?? 'Edited', proposalId, before: cur.body ?? '', ...sync }));
  const place = await placeFor(db, ws, p, { isDefaultBrain });
  if (place.adopt) {
    await rows(db.from('workspace_context_files').update({ path: p, ...(brainId ? { brain_id: brainId } : {}) }).eq('workspace_id', ws).eq('id', place.adopt));
    return after(await writeRow(db, ws, { id: place.adopt, path: p, body, title }, a, { note: note ?? 'Edited', proposalId, ...sync }));
  }
  return after(await writeRow(db, ws, { path: p, body, title }, a, { note: note ?? 'Added', proposalId, before: '', ...sync, ...place }));
}

/**
 * Move a file: its path changes (its id, versions and backlinks stay), every link to it is rewritten
 * (a version of each file that links to it), its own relative links are rewritten, and the map follows.
 */
/** A segment of the ICP: a file in icp/ other than core.md. Pure. */
export const isSegmentPath = (p) => typeof p === 'string' && p.startsWith('brain/icp/') && p !== ICP_PATH;

/** After a segment is added, archived or renamed: the scorecard follows, never awaited. */
const segmentsChanged = (writers, a) => { if (typeof writers?.afterIcp === 'function') Promise.resolve().then(() => writers.afterIcp(a)).catch(() => {}); };

export async function renameFile(db, ws, from, to, actor, { writers = {}, proposalId = null, migration = null, brainId = null, isDefaultBrain = true } = {}) {
  const a = actorOf(actor);
  const oldPath = normPath(from), newPath = normPath(to);
  if (!oldPath || !newPath || !(folderKeyOf(newPath) || isTopPath(newPath))) throw new BrainError('invalid_path');
  if (isFixedPath(oldPath) || isPersonalPath(oldPath)) throw new BrainError('fixed_file', 409);
  if (!migration && !proposalId && oldPath === 'brain/skills/brand-verification.md') throw new BrainError('fixed_file', 409);
  if (oldPath === newPath) throw new BrainError('same_path');
  const row = await first(scopeBrain(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', oldPath), brainId, isDefaultBrain).limit(1));
  if (!row) throw new BrainError('not_found', 404);
  if (!migration && !proposalId && a.kind !== 'repo') {
    const gate = await requiresProposalForWrite(db, ws, { path: oldPath, row, nextText: row.body ?? '', actor: a, origin: a.kind === 'person' ? 'person' : 'agent' });
    if (gate.required) throw new BrainError('proposal_required', 403);
  }
  if (await first(scopeBrain(db.from('workspace_context_files').select('id').eq('workspace_id', ws).eq('path', newPath), brainId, isDefaultBrain).limit(1))) throw new BrainError('path_taken', 409);
  let own = rewriteLinks(row.body, { from: newPath, fromBefore: oldPath, oldPath, newPath });
  // The front matter's folder follows the file (a top file has none).
  const pm = parseFile(own);
  if ('section' in pm.meta && pm.meta.section !== (folderKeyOf(newPath) ?? null)) own = renderFile({ ...pm.meta, section: folderKeyOf(newPath) ?? null }, pm.body);
  await rows(db.from('workspace_context_files').update({ path: newPath }).eq('workspace_id', ws).eq('id', row.id));
  await writeRow(db, ws, { id: row.id, path: newPath, body: own }, a, { note: `Moved from ${oldPath.replace(/^brain\//, '')}`, map: false, proposalId, migration, brainId, isDefaultBrain });
  const fixed = await relink(db, ws, oldPath, newPath, a, row.id);
  await rows(scopeBrain(db.from('brain_proposals').update({ path: newPath, key: newPath, section: folderKeyOf(newPath) ?? 'brain' }).eq('workspace_id', ws).eq('path', oldPath).eq('status', 'proposed'), brainId, isDefaultBrain)).catch(() => null);
  await refreshBrainMap(db, ws, { kind: 'system' }, { brainId, isDefaultBrain });
  // A renamed segment is a new slug on every rule built from it.
  if (isDefaultBrain !== false && (isSegmentPath(oldPath) || isSegmentPath(newPath))) segmentsChanged(writers, a);
  return { path: newPath, links_fixed: fixed };
}

/** Every file linking to `oldPath` rewritten to link to `newPath` (a version each). -> how many changed. */
async function relink(db, ws, oldPath, newPath, a, skipId = null) {
  let fixed = 0;
  const edges = await rows(db.from('context_file_links').select('from_file_id').eq('workspace_id', ws).eq('to_path', oldPath).limit(500)).catch(() => []);
  for (const id of [...new Set(edges.map(e => e.from_file_id))]) {
    const f = id === skipId ? null : await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('id', id).limit(1));
    if (!f?.path || f.path === BRAIN_PATH) continue;   // the map is rewritten on its own
    const next = rewriteLinks(f.body, { from: f.path, oldPath, newPath });
    if (next === f.body) continue;
    await writeRow(db, ws, { id: f.id, path: f.path, body: next }, a, { note: `Link to ${newPath.replace(/^brain\//, '')} kept after a move`, map: false });
    fixed++;
  }
  return fixed;
}

/** Files that are never archived: the root (BRAIN.md), the company file, governance and the ICP. Pure. */
export const isFixedPath = (p) => p === BRAIN_PATH || p === COMPANY_PATH || p === ICP_PATH || p === GOVERNANCE_PATH;

/**
 * Take a file out of the brain (GET-1744): kept with its versions, marked archived, off the map, out of
 * search, context and scoring, and restorable. Its open suggestions are closed (all but `keep`, the
 * archive suggestion being accepted) and its own links leave the backlinks of the files it pointed at.
 * A git-synced brain moves it to brain/_archive/ (apps/api/src/lib/brainRepo.mjs).
 */
export async function archiveFile(db, ws, path, actor, { writers = {}, note = null, proposalId = null, keep = null, brainId = null, isDefaultBrain = true } = {}) {
  const p = normPath(path);
  if (!p || isFixedPath(p) || isPersonalPath(p)) throw new BrainError('fixed_file', 409);
  const row = await first(scopeBrain(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', p), brainId, isDefaultBrain).limit(1));
  if (!row) throw new BrainError('not_found', 404);
  const a = actorOf(actor);
  if (!proposalId && a.kind !== 'repo') {
    const gate = await requiresProposalForWrite(db, ws, { path: p, row, nextText: row.body ?? '', actor: a, origin: a.kind === 'person' ? 'person' : 'agent' });
    if (gate.required) throw new BrainError('proposal_required', 403);
  }
  const { meta, body } = parseFile(row.body);
  const out = await writeRow(db, ws, { id: row.id, path: p, body: renderFile({ ...meta, status: 'archived' }, body) }, a, { note: clip(note, 200) || 'Archived', map: false, proposalId, brainId, isDefaultBrain });
  await rows(db.from('context_file_links').delete().eq('workspace_id', ws).eq('from_file_id', row.id)).catch(() => null);
  for (const op of await listProposals(db, ws, { path: p, limit: 20, brainId, isDefaultBrain }).catch(() => [])) {
    if (op.id === keep) continue;
    await rows(db.from('brain_proposals').update({ status: 'dismissed', reason: clip(`${op.reason ?? ''} (the file was archived)`, 400), decided_at: now(), updated_at: now() }).eq('id', op.id).eq('status', 'proposed')).catch(() => null);
  }
  await refreshBrainMap(db, ws, { kind: 'system' }, { brainId, isDefaultBrain });
  // A segment that's gone takes its rules with it.
  if (isDefaultBrain !== false && isSegmentPath(p)) segmentsChanged(writers, actorOf(actor));
  return out;
}

/**
 * Bring an archived file back (GET-1744): the status it had before it was archived (from its versions),
 * a new version noted "Restored", its links indexed again, back on the map. -> the row.
 */
export async function restoreFile(db, ws, path, actor, { writers = {}, proposalId = null, brainId = null, isDefaultBrain = true } = {}) {
  const p = normPath(path);
  if (!p) throw new BrainError('invalid_path');
  const a = actorOf(actor);
  const row = await first(scopeBrain(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', p), brainId, isDefaultBrain).limit(1));
  if (!row || !canRead(row, a)) throw new BrainError('not_found', 404);
  if (!proposalId && a.kind !== 'repo') {
    const gate = await requiresProposalForWrite(db, ws, { path: p, row, nextText: row.body ?? '', actor: a, origin: a.kind === 'person' ? 'person' : 'agent' });
    if (gate.required) throw new BrainError('proposal_required', 403);
  }
  const { meta, body } = parseFile(row.body);
  if (meta.status !== 'archived') throw new BrainError('not_archived', 409);
  // The newest version that was not archived says what it was.
  const before = (await versionsOf(db, ws, row.id, { limit: 200 })).map(v => parseFile(v.body ?? '').meta).find(m => m.status !== 'archived');
  const prev = before?.status ?? null;
  const next = { ...meta };
  if (prev) next.status = prev; else delete next.status;
  const out = await writeRow(db, ws, { id: row.id, path: p, body: renderFile(next, body) }, a, { note: 'Restored', map: false, proposalId, brainId, isDefaultBrain });
  await refreshBrainMap(db, ws, { kind: 'system' }, { brainId, isDefaultBrain });
  if (isDefaultBrain !== false && isSegmentPath(p)) segmentsChanged(writers, actorOf(actor));
  return out;
}

/** A member's own instructions file, created the first time it is asked for. Null for no person. */
export async function personalFile(db, ws, userId, { create = true } = {}) {
  if (!userId) return null;
  const all = await allRows(db, ws);
  const mine = all.find(r => isPersonalPath(r.path) && r.created_by === userId);
  if (mine || !create) return mine ? fileOf(mine) : null;
  const u = await first(db.from('users').select('id, name, email').eq('id', userId).limit(1)).catch(() => null);
  const name = u?.name || String(u?.email ?? '').split('@')[0] || 'me';
  const base = slug(name) ?? 'me';
  let path = `${PEOPLE_DIR}/${base}.md`;
  for (let i = 2; all.some(r => r.path === path); i++) path = `${PEOPLE_DIR}/${base}-${i}.md`;
  const row = await writeRow(db, ws, { path, body: personalText({ name: u?.name ?? null }) }, { userId, kind: 'system', name: null },
    { note: 'Started', map: false, visibility: 'boxes' });
  return fileOf(row);
}

// ── Suggested updates (diffs) ───────────────────────────────────────────────

/** A proposal as the app and agents read it: the diff from the file as it stood to the suggestion. Pure. */
export function proposalOut(p) {
  if (!p) return null;
  const diff = lineDiff(p.base_body ?? '', p.body ?? '');
  const revision = p.fields?.governance?.revision ?? revisionOf(p.body ?? '');
  return {
    ...p,
    diff,
    diff_stat: diffStat(diff),
    evidence_line: evidenceSummary(cleanEvidence(p.evidence)),
    merge: p.fields?.merge ?? null,
    archive: p.fields?.archive ?? null,
    revision,
    governance: p.fields?.governance ?? null,
    approval: p.fields?.approval ?? null,
    sync_conflict: p.fields?.sync_conflict ?? null,
  };
}

/** Open (or decided) suggestions, newest first; one folder's, one file's, or all. */
export async function listProposals(db, ws, { folder = null, path = null, status = 'proposed', limit = 200, viewer = null, brainId = null, isDefaultBrain = true } = {}) {
  let q = scopeBrain(db.from('brain_proposals').select(PROPOSAL_COLS).eq('workspace_id', ws).eq('status', status), brainId, isDefaultBrain);
  if (path) q = q.eq('path', normPath(path));
  try {
    const list = (await rows(q.order('updated_at', { ascending: false }).limit(limit))).filter(p => p.path && matchesBrain(p, brainId, isDefaultBrain));
    return list.filter(p => (!folder || folderKeyOf(p.path) === folder) && (!viewer || !isPersonalPath(p.path) || p.created_by === viewer.userId));
  } catch (e) { if (e?.code === 'brain_not_ready') return []; throw e; }
}

const changeOf = (input) => {
  const c = {};
  for (const k of ['title', 'body', 'replace', 'fields', 'links', 'status', 'source', 'template', 'section_append']) if (input[k] != null && input[k] !== '') c[k] = input[k];
  if (input.evidence) c.evidence = cleanEvidence(input.evidence);
  return c;
};

/** Where an input lands: its file (by id, path, or section and title). */
async function resolveTarget(db, ws, input, { brainId = null, isDefaultBrain = true } = {}) {
  if (input.item_id || input.file_id) {
    const raw = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('id', input.item_id ?? input.file_id).limit(1));
    if (!raw?.path) throw new BrainError('not_found', 404);
    const [row] = await hydrateSharedRows(db, ws, [raw]);
    const t = targetOf({ path: row.path, title: input.block ?? (kindOfPath(row.path) === 'blocks' ? input.title : null), block: input.block ?? null });
    return { t, row };
  }
  const t = targetOf({ path: input.path ?? null, section: input.section ?? null, title: input.block ?? input.title ?? null, key: input.key ?? null, block: input.block ?? null });
  if (t.error) throw new BrainError(t.error);
  const rawList = await rows(scopeBrain(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', t.path), brainId, isDefaultBrain).limit(brainId && isDefaultBrain !== false ? 20 : 1));
  const raw = rawList.find((r) => matchesBrain(r, brainId, isDefaultBrain)) ?? null;
  const row = raw ? (await hydrateSharedRows(db, ws, [raw]))[0] : null;
  return { t, row };
}

/**
 * Suggest a change to a file: a new file, or a change to one (fields, a line with its source, a
 * count, links to other files, or a whole new text). Needs evidence unless `requireEvidence` is off (a
 * person's edit). One open suggestion per file: a newer one is applied on top of it, its evidence
 * added. A change that changes nothing is skipped. -> { proposal, merged } | { skipped }
 */
/** The same text apart from the front matter's updated: line. Pure. */
export const sameButDate = (a, b) => a === b || String(a ?? '').replace(/^updated: .*$/m, '') === String(b ?? '').replace(/^updated: .*$/m, '');

export async function propose(db, ws, input, actor, { origin = 'agent', reason = null, requireEvidence = true, at = new Date(), match = true, judge = undefined, extraFields = null, brainId = null, isDefaultBrain = true } = {}) {
  const a = actorOf(actor);
  // A new file in objections/, competitors/ or personas/ that is the same thing as one the brain has
  // adds to that file instead (GET-1429).
  let matched = null;
  if (match && isDefaultBrain !== false) {
    const m = await matchNewFile(db, ws, input ?? {}, a, { judge });
    if (m.match) { input = m.input; matched = m.match; reason = m.input.reason; }
  }
  const change = changeOf(input ?? {});
  if (!change.title && !change.replace && !input?.path && !input?.item_id && !input?.file_id) throw new BrainError('title_required');
  const { t, row } = await resolveTarget(db, ws, input, { brainId, isDefaultBrain });
  const domainMemoryNoteOk = Boolean(parseDomainMemoryPath(t.path) && change.evidence?.note);
  if (requireEvidence && !hasEvidence(change.evidence) && !domainMemoryNoteOk) throw new BrainError('evidence_required');
  if (isPersonalPath(t.path) && row && !canRead(row, a)) throw new BrainError('not_found', 404);
  if (row && fileOf(row).status === 'archived' && !change.replace) return { skipped: 'archived' };
  const base = row?.body ?? '';
  const why = clip(reason ?? input.reason, 400) || null;
  const openList = await rows(scopeBrain(db.from('brain_proposals').select(PROPOSAL_COLS).eq('workspace_id', ws).eq('path', t.path).eq('status', 'proposed'), brainId, isDefaultBrain).limit(brainId && isDefaultBrain !== false ? 20 : 1));
  const open = openList.find((r) => matchesBrain(r, brainId, isDefaultBrain)) ?? null;
  // The file is suggested for archiving (GET-1744): nothing is added to it until someone decides.
  if (open?.fields?.archive) return { skipped: 'archive_pending', proposal: open };
  const from = open ? open.body ?? '' : base;
  const next = applyChange(t, from, change, { at, origin });
  // Only the date moved (GET-1477): nothing changed, so no suggestion and no version.
  if (sameButDate(next, from)) return { skipped: 'no_change' };
  if (!open && sameButDate(next, base)) return { skipped: 'no_change' };
  const title = t.block ?? readFile(t.path, next).title;
  const kind = row ? 'update' : 'new';
  const revision = revisionOf(next);
  const policy = await loadApprovalPolicy(db, ws);
  const rule = resolveApprovalRule(policy, {
    path: t.path,
    kind,
    origin,
    author: a,
    baseMeta: parseFile(base).meta,
    nextMeta: parseFile(next).meta,
  });
  const priorApprovals = supersedeApprovals(open?.fields?.governance?.approvals ?? [], revision);
  const governance = {
    rule: rule.rule_key,
    mode: rule.mode,
    author_user_id: a.userId,
    author_kind: a.kind,
    required_approvals: rule.required_approvals,
    requires_other_than_author: rule.requires_other_than_author,
    owner_exception_eligible: rule.owner_exception_eligible,
    reviewer_requirement: rule.reviewer_requirement,
    revision,
    approvals: priorApprovals,
  };
  const mergedFields = { ...(extraFields && typeof extraFields === 'object' ? extraFields : {}), governance };
  if (open) {
    const r = await one(db.from('brain_proposals').update({
      body: next, changes: [...(open.changes ?? []), { target: t, change, origin }], evidence: mergeEvidence(open.evidence, change.evidence),
      reason: why ?? open.reason, title, kind, fields: { ...(open.fields ?? {}), ...mergedFields },
      created_by: a.userId, created_by_kind: a.kind, origin, updated_at: now(),
    }).eq('id', open.id).select(PROPOSAL_COLS));
    return { proposal: r, merged: true, ...(matched ? { matched } : {}) };
  }
  const r = await one(db.from('brain_proposals').insert({
    workspace_id: ws, ...(brainId ? { brain_id: brainId } : {}), section: t.folder ?? 'brain', key: t.path, path: t.path, item_id: null, kind, title,
    body: next, base_body: base, changes: [{ target: t, change, origin }], fields: mergedFields, evidence: change.evidence ?? {}, reason: why, origin, status: 'proposed',
    created_by: a.userId, created_by_kind: a.kind,
  }).select(PROPOSAL_COLS));
  return { proposal: r, merged: false, ...(matched ? { matched } : {}) };
}

/**
 * Propose an update to the workspace's approval policy (brain/GOVERNANCE.md).
 * Policy changes always go through the proposal review loop and never apply silently.
 */
export async function proposeApprovalPolicy(db, ws, patch, actor, { reason = null } = {}) {
  const current = await loadApprovalPolicy(db, ws);
  const next = normalizeApprovalPolicy({ ...current, ...(patch && typeof patch === 'object' ? patch : {}) });
  const text = renderApprovalPolicy(next);
  return propose(
    db, ws,
    { path: GOVERNANCE_PATH, replace: text, reason: reason ?? 'Updated approval policy' },
    actor,
    { origin: 'person', requireEvidence: false, match: false },
  );
}

/**
 * Was the file's latest version written from this suggestion? An accept that wrote the file but could
 * not close the suggestion (GET-1425: the old item_id foreign key) leaves exactly that: accepting again
 * writes the suggested text, not its changes applied a second time.
 */
async function lastWriteWas(db, ws, fileId, proposalId) {
  try {
    const v = await first(db.from('workspace_context_file_versions').select('based_on, created_at').eq('workspace_id', ws).eq('file_id', fileId).order('created_at', { ascending: false }).limit(1));
    return v?.based_on?.proposal_id === proposalId;
  } catch { return false; }
}

/**
 * Accept or dismiss a suggestion. Accepting enforces the workspace's active approval policy
 * (brain/GOVERNANCE.md): mutual review, revision-bound approvals, scoped skill-owner exception,
 * and full approval provenance stored on both the proposal and the resulting file version.
 * -> { proposal, file?, pending_review?, revision_changed?, approvals_count?, approvals_required? }
 */
export async function decideProposal(db, ws, id, decision, actor, { writers = {}, edits = null, note = null, reason = null, expectedRevision = null, systemAutoAccept = false } = {}) {
  if (!['accept', 'dismiss'].includes(decision)) throw new BrainError('invalid_decision');
  const p = await first(db.from('brain_proposals').select(PROPOSAL_COLS).eq('workspace_id', ws).eq('id', id).limit(1));
  if (!p) throw new BrainError('not_found', 404);
  if (p.status !== 'proposed') throw new BrainError('already_decided', 409);
  const a = actorOf(actor);

  if (decision === 'dismiss') {
    const r = await one(db.from('brain_proposals').update({ status: 'dismissed', decided_by: a.userId, decided_at: now(), updated_at: now() })
      .eq('id', id).eq('status', 'proposed').select(PROPOSAL_COLS));
    return { proposal: r ?? { ...p, status: 'dismissed' }, file: null };
  }

  const currentRevision = revisionOf(p.body ?? '');
  if (expectedRevision && expectedRevision !== currentRevision) throw new BrainError('revision_mismatch', 409);

  const allowSystemAuto = systemAutoAccept === true
    && p.path !== GOVERNANCE_PATH
    && (p.origin === 'setup' || (p.origin === 'memory' && p.created_by_kind === 'system' && classifyBrainPath(p.path) !== 'core_governance'));

  const decidedAt = now();
  const effectiveReason = clip(reason ?? p.reason ?? null, 400) || null;
  let approvalRecord = null;
  let finalGovernance = p.fields?.governance ?? null;

  if (allowSystemAuto) {
    approvalRecord = {
      author: { user_id: p.created_by ?? null, kind: p.created_by_kind ?? p.origin ?? 'system' },
      reviewers: [],
      reviewer_id: null,
      approved_at: decidedAt,
      reason: effectiveReason ?? 'Auto-accepted by system policy',
      evidence: cleanEvidence(p.evidence ?? {}),
      revision: currentRevision,
      rule: 'system_auto_accept',
      mode: 'system_auto_accept',
      actor_kind: 'system',
      auto_accepted: true,
      unreviewed: true,
      owner_exception: false,
    };
  }

  if (!allowSystemAuto) {
    let policy;
    let reviewers;
    try {
      [policy, reviewers] = await Promise.all([
        loadApprovalPolicy(db, ws, { strict: true }),
        eligibleReviewers(db, ws),
      ]);
    } catch {
      throw new BrainError('governance_unavailable', 503);
    }
    const isMultiReviewer = reviewers.length >= 2;
    const baseMeta = parseFile(p.base_body ?? '').meta;
    const nextMeta = parseFile(p.body ?? '').meta;
    const rule = resolveApprovalRule(policy, {
      path: p.path,
      kind: p.kind,
      origin: p.origin,
      author: { userId: p.created_by ?? null, kind: p.created_by_kind ?? p.origin ?? 'agent' },
      baseMeta,
      nextMeta,
    });

    const isEditedText = edits?.text != null && String(edits.text) !== (p.body ?? '');
    if (rule.mode !== 'none' && !a.userId) throw new BrainError('reviewer_required', 403);

    // Editing the proposal text creates a NEW revision and invalidates prior approvals on the old revision
    // (including merge proposals and skill edits that escape owner_within_scope).
    if (isEditedText && !p.fields?.archive && isMultiReviewer) {
      const nextBody = String(edits.text);
      const nextRule = resolveApprovalRule(policy, {
        path: p.path,
        kind: p.kind,
        origin: 'person',
        author: { userId: a.userId, kind: a.kind },
        baseMeta,
        nextMeta: parseFile(nextBody).meta,
      });
      const canSelfApplyEdit = !p.fields?.merge && (
        (nextRule.mode === 'owner_within_scope' && nextRule.owner_exception_eligible)
        || (nextRule.mode === 'single_reviewer' && nextRule.rule_key !== 'core_governance')
        || nextRule.mode === 'none'
      );
      if (!canSelfApplyEdit) {
        const nextRevision = revisionOf(nextBody);
        const superseded = supersedeApprovals(p.fields?.governance?.approvals ?? [], nextRevision);
        const editorApproval = { user_id: a.userId, kind: a.kind, approved_at: decidedAt, revision: nextRevision, reason: effectiveReason };
        const requiredAfterEdit = nextRule.requires_other_than_author ? 2 : Math.max(1, nextRule.required_approvals);
        const nextGovernance = {
          rule: nextRule.rule_key,
          mode: nextRule.mode,
          author_user_id: a.userId,
          author_kind: a.kind,
          required_approvals: requiredAfterEdit,
          requires_other_than_author: true,
          owner_exception_eligible: false,
          reviewer_requirement: 'other_person',
          revision: nextRevision,
          approvals: [...superseded, editorApproval],
        };
        const updated = await one(db.from('brain_proposals').update({
          body: nextBody,
          origin: 'person',
          created_by: a.userId,
          created_by_kind: a.kind,
          fields: { ...(p.fields ?? {}), governance: nextGovernance },
          updated_at: decidedAt,
        }).eq('id', id).eq('status', 'proposed').select(PROPOSAL_COLS));
        return {
          proposal: updated ?? { ...p, body: nextBody, origin: 'person', fields: { ...(p.fields ?? {}), governance: nextGovernance } },
          file: null,
          pending_review: true,
          revision_changed: true,
          approvals_count: 1,
          approvals_required: requiredAfterEdit,
        };
      }
    }

    const existingAll = supersedeApprovals(p.fields?.governance?.approvals ?? [], currentRevision);
    const active = activeApprovalsFor(existingAll, currentRevision);
    let usedOwnerException = false;

    if (rule.mode !== 'none' && isMultiReviewer) {
      if (rule.mode === 'owner_within_scope' && rule.owner_exception_eligible) {
        if (rule.skill_owner && String(a.userId) === String(rule.skill_owner)) {
          usedOwnerException = true;
        } else if (p.created_by && a.userId === p.created_by) {
          throw new BrainError('second_reviewer_required', 403);
        }
      } else if (rule.mode === 'other_reviewer' || (rule.mode === 'both_reviewers' && rule.required_approvals === 1)) {
        if (p.created_by && a.userId === p.created_by) {
          throw new BrainError('second_reviewer_required', 403);
        }
      } else if (rule.mode === 'both_reviewers' && rule.required_approvals === 2) {
        if (active.some((x) => x.user_id === a.userId)) {
          throw new BrainError('already_approved_by_you', 409);
        }
        const nextEntry = { user_id: a.userId, kind: a.kind, approved_at: decidedAt, revision: currentRevision, reason: effectiveReason };
        const nextActive = [...active, nextEntry];
        const nextAll = [...existingAll, nextEntry];
        const nextGovernance = {
          rule: rule.rule_key,
          mode: rule.mode,
          author_user_id: p.created_by ?? null,
          author_kind: p.created_by_kind ?? p.origin ?? 'agent',
          required_approvals: 2,
          requires_other_than_author: false,
          owner_exception_eligible: false,
          reviewer_requirement: rule.reviewer_requirement,
          revision: currentRevision,
          approvals: nextAll,
        };
        if (nextActive.length < 2) {
          const updated = await one(db.from('brain_proposals').update({
            fields: { ...(p.fields ?? {}), governance: nextGovernance },
            updated_at: decidedAt,
          }).eq('id', id).eq('status', 'proposed').select(PROPOSAL_COLS));
          return {
            proposal: updated ?? { ...p, fields: { ...(p.fields ?? {}), governance: nextGovernance } },
            file: null,
            pending_review: true,
            approvals_count: nextActive.length,
            approvals_required: 2,
          };
        }
      }
    }

    const finalEntry = { user_id: a.userId, kind: a.kind, approved_at: decidedAt, revision: currentRevision, reason: effectiveReason };
    const finalActive = active.some((x) => x.user_id === a.userId) ? active : [...active, finalEntry];
    const finalAll = existingAll.some((x) => !x.superseded && x.revision === currentRevision && x.user_id === a.userId)
      ? existingAll
      : [...existingAll, finalEntry];
    finalGovernance = {
      rule: rule.rule_key,
      mode: rule.mode,
      author_user_id: p.created_by ?? null,
      author_kind: p.created_by_kind ?? p.origin ?? 'agent',
      required_approvals: isMultiReviewer ? rule.required_approvals : Math.min(1, rule.required_approvals),
      requires_other_than_author: isMultiReviewer ? rule.requires_other_than_author : false,
      owner_exception_eligible: rule.owner_exception_eligible,
      reviewer_requirement: rule.reviewer_requirement,
      revision: currentRevision,
      approvals: finalAll,
    };
    approvalRecord = {
      author: { user_id: p.created_by ?? null, kind: p.created_by_kind ?? p.origin ?? 'agent' },
      reviewers: finalActive,
      reviewer_id: a.userId,
      approved_at: decidedAt,
      reason: effectiveReason,
      evidence: cleanEvidence(p.evidence ?? {}),
      revision: currentRevision,
      rule: rule.rule_key,
      mode: rule.mode,
      owner_exception: usedOwnerException,
    };
  }

  let file = null;
  if (p.fields?.merge) return acceptMerge(db, ws, p, a, { writers, edits, note, approvalRecord, finalGovernance });
  if (p.fields?.archive) return acceptArchive(db, ws, p, a, { writers, note, approvalRecord, finalGovernance });
  const propBrainId = p.brain_id ?? null;
  const propIsDefault = !propBrainId ? true : (await first(db.from('brains').select('is_default, slug').eq('workspace_id', ws).eq('id', propBrainId).limit(1)).catch(() => null))?.is_default ?? true;
  const curList = await rows(scopeBrain(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', p.path), propBrainId, propIsDefault).limit(propBrainId && propIsDefault !== false ? 20 : 1));
  const curRaw = curList.find((r) => matchesBrain(r, propBrainId, propIsDefault)) ?? null;
  const cur = curRaw ? (await hydrateSharedRows(db, ws, [curRaw]))[0] : null;
  let text = p.body ?? '';
  if (edits?.text != null) text = String(edits.text);
  else if (cur && (cur.body === p.body || await lastWriteWas(db, ws, cur.shared_source_file_id ?? cur.id, p.id))) text = p.body ?? '';
  else if ((cur?.body ?? '') !== (p.base_body ?? '')) {
    text = cur?.body ?? '';
    for (const c of p.changes ?? []) text = applyChange(retarget(c.target ?? targetOf({ path: p.path })), text, c.change ?? {}, { origin: c.origin ?? p.origin });
  }
  const row = await writeFile(db, ws, { path: p.path, text }, a, {
    writers,
    note: note ?? (p.reason ? `Accepted: ${p.reason}` : 'Accepted a suggested update'),
    proposalId: p.id,
    approval: approvalRecord,
    evidence: p.evidence ?? null,
    accepted: true,
    brainId: propBrainId,
    isDefaultBrain: propIsDefault,
  });
  file = fileOf(row);
  // item_id is the old model's (it references brain_items): a file's id never goes there (GET-1425).
  const nextFields = {
    ...(p.fields ?? {}),
    ...(finalGovernance ? { governance: finalGovernance } : {}),
    ...(approvalRecord ? { approval: approvalRecord } : {}),
  };
  const r = await one(db.from('brain_proposals').update({
    status: 'accepted',
    fields: nextFields,
    decided_by: a.userId,
    decided_at: decidedAt,
    updated_at: decidedAt,
  }).eq('id', id).eq('status', 'proposed').select(PROPOSAL_COLS));
  return { proposal: r ?? { ...p, status: 'accepted', fields: nextFields }, file };
}

// ── Setup research: written, not suggested (GET-1425) ───────────────────────

/** The note on a version the setup research wrote. */
export const SETUP_NOTE = 'From setup research';
const setupNote = (reason) => { const r = clip(reason, 160); return r ? `${SETUP_NOTE}: ${r}` : SETUP_NOTE; };

/**
 * What the research setup finds (the person's own agent running setup, or the server's run) is written
 * into the files directly, as a version noted "From setup research": the person asked for it. It still
 * needs a source. The ICP goes through the ICP writer; where there is none (the worker), it stays a
 * suggestion with origin 'setup', which the next read of the brain accepts (acceptSetupProposals).
 * -> { applied: true, file, path, created } | { proposal, merged } | { skipped }
 */
export async function applySetup(db, ws, input, actor, { writers = {}, reason = null, at = new Date(), judge = undefined, brainId = null, isDefaultBrain = true } = {}) {
  // Research that finds a competitor or persona the brain already has under another name adds to it (GET-1429).
  if (isDefaultBrain !== false) {
    const m = await matchNewFile(db, ws, input ?? {}, actorOf(actor), { judge });
    if (m.match) { input = m.input; reason = m.input.reason; }
  }
  const change = changeOf(input ?? {});
  if (!change.title && !change.replace && !input?.path && !input?.item_id && !input?.file_id) throw new BrainError('title_required');
  if (!hasEvidence(change.evidence)) throw new BrainError('evidence_required');
  const { t, row } = await resolveTarget(db, ws, input, { brainId, isDefaultBrain });
  if (isPersonalPath(t.path)) throw new BrainError('not_found', 404);
  if (t.path === GOVERNANCE_PATH) return propose(db, ws, input, actor, { origin: 'setup', reason, at, brainId, isDefaultBrain });
  if (t.path === ICP_PATH && isDefaultBrain !== false && typeof writers.icp !== 'function') return propose(db, ws, input, actor, { origin: 'setup', reason, at, brainId, isDefaultBrain });
  if (row && fileOf(row).status === 'archived' && !change.replace) return { skipped: 'archived' };
  const text = applyChange(t, row?.body ?? '', change, { at, origin: 'setup' });
  if (row && text === row.body) return { skipped: 'no_change' };
  const [policy, reviewers] = await Promise.all([loadApprovalPolicy(db, ws), eligibleReviewers(db, ws)]);
  // GET-1978: in a multi-reviewer workspace, setup research stays a proposal until a person accepts it
  // unless the workspace explicitly opted into auto_accept_setup in brain/GOVERNANCE.md.
  if (!policy.auto_accept_setup && reviewers.length >= 2) {
    return propose(db, ws, { ...input, path: t.path }, actor, { origin: 'setup', reason, at, match: false, brainId, isDefaultBrain });
  }
  const systemApproval = policy.auto_accept_setup
    ? {
        author: { user_id: actorOf(actor).userId, kind: actorOf(actor).kind },
        reviewers: [],
        reviewer_id: null,
        approved_at: now(),
        reason: clip(reason ?? input.reason ?? 'Setup research auto-accepted', 400),
        evidence: cleanEvidence(change.evidence ?? {}),
        revision: revisionOf(text),
        rule: 'system_auto_accept',
        mode: 'system_auto_accept',
        actor_kind: 'system',
        auto_accepted: true,
        unreviewed: true,
        owner_exception: false,
      }
    : null;
  const out = await writeFile(db, ws, { path: t.path, text }, actor, {
    writers,
    note: setupNote(reason ?? input.reason),
    evidence: change.evidence ?? null,
    approval: systemApproval,
    brainId,
    isDefaultBrain,
  });
  return { applied: true, file: fileOf(out), path: t.path, created: !row };
}

/**
 * Open suggestions from the setup research are ONLY auto-accepted when the workspace explicitly
 * enabled `auto_accept_setup: true` in brain/GOVERNANCE.md (GET-1978). By default, setup proposals
 * stay open until a person reviews and accepts them. When opted in, each acceptance records
 * `{ actor_kind: 'system', auto_accepted: true, unreviewed: true }` on the proposal and version.
 * -> [{ id, path }] accepted
 */
export async function acceptSetupProposals(db, ws, { writers = {} } = {}) {
  const policy = await loadApprovalPolicy(db, ws);
  if (!policy.auto_accept_setup) return [];
  let open;
  try { open = await rows(db.from('brain_proposals').select(PROPOSAL_COLS).eq('workspace_id', ws).eq('status', 'proposed').eq('origin', 'setup').limit(200)); }
  catch { return []; }
  const done = [];
  for (const p of open.filter(x => x.path).sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)))) {
    if (p.path === GOVERNANCE_PATH) continue;
    if (p.path === ICP_PATH && typeof writers.icp !== 'function') continue;
    if (isPersonalPath(p.path)) continue;
    try {
      await decideProposal(db, ws, p.id, 'accept', { kind: 'system', userId: null }, { writers, note: setupNote(p.reason), systemAutoAccept: true });
      done.push({ id: p.id, path: p.path });
    } catch (e) { console.warn(`[brain] setup suggestion ${p.id} (${p.path}) not accepted: ${e?.message ?? e}`); }
  }
  return done;
}

/**
 * Apply a change directly when permitted by the workspace's approval policy; otherwise route to a
 * proposal so protected shared content can never be overwritten silently (GET-1964).
 * -> { file, changed, routed_to_proposal?, proposal?, merged?, skipped?, matched? }
 */
export async function applyDirect(db, ws, input, actor, { writers = {}, note = null, origin = 'person', at = new Date(), match = true, judge = undefined, brainId = null, isDefaultBrain = true } = {}) {
  const a = actorOf(actor);
  let matched = null;
  if (match && isDefaultBrain !== false) {
    const m = await matchNewFile(db, ws, input ?? {}, a, { judge });
    if (m.match) { input = m.input; matched = m.match; note = note ? `${note} (${m.input.reason})` : m.input.reason; }
  }
  const { t, row } = await resolveTarget(db, ws, input, { brainId, isDefaultBrain });
  const text = applyChange(t, row?.body ?? '', changeOf(input), { at, origin });
  if (row && text === row.body) return { file: fileOf(row), changed: false, ...(matched ? { matched } : {}) };
  const gate = await requiresProposalForWrite(db, ws, { path: t.path, row, nextText: text, actor: a, origin });
  if (gate.required) {
    const r = await propose(
      db, ws,
      { ...input, path: t.path },
      a,
      { origin: a.kind === 'person' ? 'person' : origin, reason: note ?? input?.reason ?? 'Routed to proposal for review', requireEvidence: false, match: false, at, brainId, isDefaultBrain },
    );
    return {
      file: row ? fileOf(row) : null,
      changed: false,
      routed_to_proposal: true,
      proposal: r.proposal ?? null,
      merged: !!r.merged,
      ...(r.skipped ? { skipped: r.skipped } : {}),
      ...(matched ? { matched } : {}),
    };
  }
  const approval = gate.reason === 'skill_owner_within_scope'
    ? {
        author: { user_id: a.userId, kind: a.kind },
        reviewers: a.userId ? [{ user_id: a.userId, kind: a.kind, approved_at: now(), revision: revisionOf(text), reason: note ?? 'Skill owner update within scope' }] : [],
        reviewer_id: a.userId,
        approved_at: now(),
        reason: note ?? 'Skill owner update within scope',
        revision: revisionOf(text),
        rule: 'skill_owner_update',
        mode: 'owner_within_scope',
        owner_exception: true,
      }
    : null;
  const out = await writeFile(db, ws, { path: t.path, text }, a, { writers, note, approval, brainId, isDefaultBrain });
  return { file: fileOf(out), changed: true, ...(matched ? { matched } : {}) };
}

/**
 * An item-shaped write, for callers that think in sections and titles (and the tests): the change
 * applied directly, as a version. -> the file as an item ({ id, path, section, key, title, body,
 * fields, evidence, version, changed }).
 */
export async function saveItem(db, ws, input, actor, { writers = {}, note = null, origin = 'person' } = {}) {
  const r = await applyDirect(db, ws, { ...input, item_id: input.id ?? input.item_id ?? null }, actor, { writers, note, origin });
  if (r.routed_to_proposal) {
    return {
      id: r.file?.id ?? null,
      path: r.file?.path ?? r.proposal?.path ?? null,
      title: r.file?.title ?? r.proposal?.title ?? input.title ?? null,
      routed_to_proposal: true,
      proposal: r.proposal ?? null,
      version: 0,
      changed: false,
    };
  }
  const [item] = itemsOf([r.file]);
  const versions = await versionsOf(db, ws, r.file.id, { limit: 200 });
  return { ...(item ?? { id: r.file.id, path: r.file.path, title: r.file.title, body: r.file.content, fields: r.file.fields }), version: versions.length || 1, changed: r.changed };
}

/** A file by id as an item, with its versions (newest first), or null. */
export async function getItem(db, ws, id, { versions = true } = {}) {
  const f = await getFile(db, ws, id, {}, { versions });
  if (!f) return null;
  const [item] = itemsOf([f]);
  return { ...(item ?? { id: f.id, path: f.path, title: f.title, body: f.content, fields: f.fields }), version: f.version, links: f.links, backlinks: f.backlinks, ...(versions ? { versions: f.versions } : {}) };
}

// ── Items: the update loop's and the objections workflow's view of files ──────

const LEGACY_SECTION = { persona: 'personas', objection: 'objections', competitor: 'competitors', overview: 'market' };
/**
 * Files as the items the update loop and the workflow match against: { id, section, key, title, body,
 * fields, status ('live' | 'archived'), path }. The ICP mirror is market/icp. Pure.
 */
export function itemsOf(files) {
  return files.map(f => {
    const section = LEGACY_SECTION[f.kind] ?? (f.path === ICP_PATH ? 'market' : null);
    if (!section) return null;
    const key = f.kind === 'overview' ? 'overview' : f.path === ICP_PATH ? 'icp' : f.name.replace(/\.md$/, '');
    return { id: f.id, path: f.path, section, key, title: f.title, body: f.content, fields: f.fields, evidence: f.evidence, status: f.status === 'archived' ? 'archived' : 'live' };
  }).filter(Boolean);
}

/** One old section's items (objections, competitors, personas, market), team files only. */
export async function listItems(db, ws, section, { archived: withArchived = false } = {}) {
  const items = itemsOf(await listFiles(db, ws, {}, { archived: true })).filter(i => i.section === section);
  return withArchived ? items : items.filter(i => i.status === 'live');
}

// ── Sources outside the brain, and moving in ────────────────────────────────

/**
 * The ICP foundation into brain/icp/core.md: created when missing, a new version when the foundation
 * changed after the file. Best effort.
 */
export async function syncIcp(db, ws) {
  const icp = await db.from('foundations').select('body_md, updated_at').eq('workspace_id', ws).eq('kind', 'icp').limit(1).then(r => r?.data?.[0] ?? null, () => null);
  if (!icp?.body_md?.trim()) return false;
  const cur = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', ICP_PATH).limit(1));
  const prose = String(icp.body_md).trim();
  if (cur && (stripFrontMatter(cur.body).trim() === prose || String(icp.updated_at ?? '') <= String(cur.updated_at ?? ''))) return false;
  const { meta } = parseFile(cur?.body ?? '');
  const body = renderFile({ section: 'icp', title: 'Ideal customer profile', status: meta.status ?? 'hypothesis', ...meta, updated: String(icp.updated_at ?? now()).slice(0, 10) }, prose);
  await writeRow(db, ws, { id: cur?.id ?? null, path: ICP_PATH, body, title: 'Ideal customer profile' }, { kind: 'system' }, { note: cur ? 'Changed at the source (ICP)' : 'From the ICP' });
  return true;
}

/** Pages that are brain files in place: the About us file and the competitor pages get their paths. */
async function adoptPages(db, ws) {
  const pages = await rows(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).is('path', null).or(`kind.eq.about,folder.eq.${COMPETITOR_FOLDER}`).limit(500));
  if (!pages.length) return 0;
  const taken = new Set((await allRows(db, ws)).map(r => r.path));
  let n = 0;
  for (const f of pages) {
    let path;
    if (f.kind === 'about') { path = COMPANY_PATH; if (taken.has(path)) continue; }
    else {
      const base = slug(f.title) ?? 'competitor';
      path = `brain/competitors/${base}.md`;
      for (let i = 2; taken.has(path); i++) path = `brain/competitors/${base}-${i}.md`;
    }
    await rows(db.from('workspace_context_files').update({ path }).eq('workspace_id', ws).eq('id', f.id));
    taken.add(path);
    await indexLinks(db, ws, { ...f, path });
    n++;
  }
  return n;
}

const SECTION_OF_ITEM = (it) => it.section === 'market' && it.key === 'overview' ? { section: 'market', title: 'Overview' } : { section: it.section, title: it.title, key: it.key };

/** The brain's old items (GET-1405) into files, once each: a file (or a block) that is already there is left alone. */
async function migrateItems(db, ws, a) {
  let items;
  try {
    const r = await db.from('brain_items').select('id, section, key, title, body, fields, evidence, status, origin, link_kind, link_id, created_at, updated_at').eq('workspace_id', ws).eq('status', 'live').limit(2000);
    if (r?.error) return 0;
    items = r?.data ?? [];
  } catch { return 0; }
  let n = 0;
  for (const it of items) {
    const t = targetOf(SECTION_OF_ITEM(it));
    if (t.error) continue;
    const row = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', t.path).limit(1));
    const change = { title: it.title, body: it.link_kind || (row && !t.blockFile) ? null : it.body || null, fields: it.fields ?? {}, evidence: it.evidence ?? {} };
    if (row) {
      // A linked page (the About us file, a competitor page, the ICP) or a block file: the item's fields
      // and evidence go in once, while the file has no front matter (or no block) yet.
      const has = t.blockFile ? readFile(t.path, row.body).blocks?.some(b => slug(b.title) === slug(t.block)) : Object.keys(parseFile(row.body).meta).length > 0 && !it.link_kind;
      if (has || (it.link_kind && Object.keys(parseFile(row.body).meta).length)) continue;
      const text = applyChange(t, row.body, change, { origin: it.origin ?? 'migrated', at: it.updated_at ?? new Date() });
      if (text !== row.body) { await writeRow(db, ws, { id: row.id, path: t.path, body: text }, a, { note: 'From the GTM Brain items', migration: DOCUMENTED_BRAIN_MIGRATIONS['items-to-files-2026-02'], map: false }); n++; }
      continue;
    }
    if (it.link_kind) continue;   // its page is gone: nothing to carry
    // The item's earlier versions first, oldest first, so the file's history starts where the item's did.
    const hist = t.blockFile ? [] : await rows(db.from('brain_item_versions').select('version, title, body, fields, evidence, note, created_at').eq('workspace_id', ws).eq('item_id', it.id).order('version', { ascending: true }).limit(50)).catch(() => []);
    const text = applyChange(t, '', { ...change, body: it.body || null }, { origin: it.origin ?? 'migrated', at: it.updated_at ?? new Date() });
    const place = await placeFor(db, ws, t.path);
    const created = await writeRow(db, ws, { path: t.path, body: text, title: t.blockFile ? null : it.title }, a, { note: 'From the GTM Brain items', migration: DOCUMENTED_BRAIN_MIGRATIONS['items-to-files-2026-02'], map: false, ...place });
    for (const v of hist.slice(0, -1)) {
      // Dated as they were, so they sort before the file's first version here.
      const body = applyChange(t, '', { title: v.title, body: v.body || null, fields: v.fields ?? {}, evidence: v.evidence ?? {} }, { origin: 'migrated', at: v.created_at ?? new Date() });
      await rows(db.from('workspace_context_file_versions').insert({ workspace_id: ws, file_id: created.id, title: v.title, kind: created.kind, body, author_kind: 'root',
        changelog: clip(`Earlier version ${v.version}${v.note ? `: ${v.note}` : ''}`, 200), ...(v.created_at ? { created_at: v.created_at } : {}) })).catch(() => null);
    }
    n++;
  }
  return n;
}

/** The Objection playbook page as objection files, once: only when the brain has no objection yet. */
export async function importObjectionPage(db, ws, a = { kind: 'system' }) {
  if ((await listItems(db, ws, 'objections', { archived: true })).length) return 0;
  const page = await objectionPlaybookOrLegacy(db, ws).catch(() => null);
  let n = 0;
  for (const s of (page?.sections ?? []).filter(x => x?.label && String(x.body ?? '').trim()).slice(0, 40)) {
    if (/^(overview|summary|how to use)/i.test(s.label)) continue;
    const answer = String(s.body).split('\n').find(l => /^\s*[-*]?\s*\**answer/i.test(l));
    const t = targetOf({ section: 'objections', title: s.label });
    if (t.error) continue;
    if (await first(db.from('workspace_context_files').select('id').eq('workspace_id', ws).eq('path', t.path).limit(1))) continue;
    const text = applyChange(t, '', { title: String(s.label).slice(0, 160), body: String(s.body).trim(),
      fields: { response: answer ? answer.replace(/^\s*[-*]?\s*\**answer[^:]*:\**\s*/i, '') : null }, evidence: { sources: [{ title: page.title ?? 'Objection playbook' }] } }, { origin: 'page' });
    await writeRow(db, ws, { path: t.path, body: text }, actorOf(a), { note: 'From the Objection playbook page', migration: DOCUMENTED_BRAIN_MIGRATIONS['objection-page-import-2026-02'], map: false });
    n++;
  }
  if (n) await refreshBrainMap(db, ws);
  return n;
}

/** Old open suggestions (on items) as suggestions on files: their diffs worked out once. */
async function migrateProposals(db, ws) {
  let open;
  try {
    const r = await db.from('brain_proposals').select(PROPOSAL_COLS).eq('workspace_id', ws).eq('status', 'proposed').is('path', null).limit(500);
    if (r?.error) return 0;
    open = r?.data ?? [];
  } catch { return 0; }
  let n = 0;
  for (const p of open) {
    const t = targetOf(SECTION_OF_ITEM({ section: p.section, key: p.key, title: p.title }));
    if (t.error) continue;
    if (await first(db.from('brain_proposals').select('id').eq('workspace_id', ws).eq('path', t.path).eq('status', 'proposed').limit(1))) {
      await rows(db.from('brain_proposals').update({ status: 'dismissed', reason: clip(`${p.reason ?? ''} (folded into the file's open suggestion)`, 400), decided_at: now() }).eq('id', p.id));
      continue;
    }
    const row = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', t.path).limit(1));
    const change = { title: p.title, body: p.body ?? null, fields: p.fields ?? {}, evidence: p.evidence ?? {} };
    const next = applyChange(t, row?.body ?? '', change, { origin: p.origin ?? 'agent' });
    await rows(db.from('brain_proposals').update({ path: t.path, key: t.path, section: t.folder ?? 'brain', item_id: null, kind: row ? 'update' : 'new',
      base_body: row?.body ?? '', body: next, changes: [{ target: t, change, origin: p.origin ?? 'agent' }] }).eq('id', p.id));
    n++;
  }
  return n;
}

/**
 * The layout before GET-1416 onto the new one (top files, four folders), idempotently. Each old file
 * that moved whole (company/COMPANY.md -> COMPANY.md, icp/ICP.md -> icp/core.md, ...) is renamed: its
 * id, versions and backlinks stay, every link to it is rewritten. Each old file that merges into a
 * section of a top file (messaging/PILLARS.md -> VALUE-PROP.md "Pillars", market/KEYWORDS.md ->
 * MARKET.md "Keywords", ...) is written into it as a new version, the links to it are rewritten, and
 * it is archived with its versions (nothing is deleted). Open suggestions on the old files are moved
 * onto the new ones, their changes applied again. A second run finds nothing to do. -> how many files moved.
 */
const BLOCK_MOVES = [
  { kind: 'signal', from: MARKET_PATH, section: 'Signals', folder: 'signals' },
  { kind: 'pillar', from: VALUE_PROP_PATH, section: 'Pillars', folder: 'pillars' },
];

/**
 * The signals in MARKET.md's Signals section and the pillars in VALUE-PROP.md's Pillars section, each
 * moved into a file of its own in signals/ and pillars/ (GET-1472), then the section taken out of the
 * top file. A file already there by that name keeps its text. Runs until the sections are gone.
 */
export async function moveBlocksToFolders(db, ws, actor = { kind: 'system' }) {
  const a = actorOf(actor);
  const all = await allRows(db, ws);
  let moved = 0;
  for (const m of BLOCK_MOVES) {
    const row = all.find(r => r.path === m.from);
    if (!row) continue;
    const { meta, body } = parseFile(row.body ?? '');
    const parts = splitSections(body);
    const at = parts.sections.findIndex(x => x.heading.trim().toLowerCase() === m.section.toLowerCase());
    if (at < 0) continue;
    const blocks = blocksOf(m.kind, body, m.section).filter(b => String(b.title ?? '').trim());
    for (const b of blocks) {
      const path = `brain/${m.folder}/${slug(b.title)}.md`;
      if (!slug(b.title) || all.some(r => r.path === path)) continue;
      const text = applyChange(targetOf({ path }), '', { title: b.title, body: b.text || null, fields: b.fields ?? {} }, { origin: 'migration' });
      await writeRow(db, ws, { path, body: text, title: b.title }, a, { note: `Moved from ${m.from.split('/').pop()}`, migration: DOCUMENTED_BRAIN_MIGRATIONS['blocks-to-folders-2026-03'], map: false });
      moved++;
    }
    parts.sections.splice(at, 1);
    await writeRow(db, ws, { id: row.id, path: row.path, body: renderFile(meta, joinSections(parts)), title: row.title }, a, { note: `${m.section} moved to ${m.folder}/`, migration: DOCUMENTED_BRAIN_MIGRATIONS['blocks-to-folders-2026-03'], map: false });
    moved++;
  }
  return moved;
}

export async function migrateLayout(db, ws, actor = { kind: 'system' }) {
  const a = actorOf(actor);
  const all = await allRows(db, ws);
  const old = all.filter(r => legacyTarget(r.path) && fileOf(r).status !== 'archived');
  let moved = 0;
  // Whole files first, so a merge finds its target (VALUE-PROP.md, MARKET.md) where it now lives.
  const whole = old.filter(r => !legacyTarget(r.path).section).sort((x, y) => x.path.localeCompare(y.path));
  const merged = old.filter(r => legacyTarget(r.path).section).sort((x, y) => x.path.localeCompare(y.path));
  for (const r of whole) {
    const to = legacyTarget(r.path).path;
    const taken = await first(db.from('workspace_context_files').select('id').eq('workspace_id', ws).eq('path', to).limit(1));
    if (!taken) { await renameFile(db, ws, r.path, to, a, { migration: DOCUMENTED_BRAIN_MIGRATIONS['layout-v2-2026-03'] }); moved++; continue; }
    merged.push({ ...r, into: { path: to, section: fileOf(r).title } });   // both there: the old one merges in
  }
  for (const r of merged) {
    const t = r.into ?? legacyTarget(r.path, fileOf(r).title);
    const src = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('id', r.id).limit(1));
    if (!src) continue;
    const cur = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', t.path).limit(1));
    const text = mergeFileText({ targetPath: t.path, targetText: cur?.body ?? '', sourcePath: src.path, sourceText: src.body ?? '', section: t.section });
    const short = src.path.replace(/^brain\//, '');
    if (!cur || text !== cur.body) await writeFile(db, ws, { path: t.path, text }, a, { note: `Merged in ${short}`, migration: DOCUMENTED_BRAIN_MIGRATIONS['layout-v2-2026-03'] });
    await relink(db, ws, src.path, t.path, a, src.id);
    const { meta, body } = parseFile(src.body ?? '');
    await writeRow(db, ws, { id: src.id, path: src.path, body: renderFile({ ...meta, status: 'archived' }, body) }, a, { note: `Merged into ${t.path.replace(/^brain\//, '')}`, migration: DOCUMENTED_BRAIN_MIGRATIONS['layout-v2-2026-03'], map: false });
    await rows(db.from('context_file_links').delete().eq('workspace_id', ws).eq('from_file_id', src.id)).catch(() => null);
    moved++;
  }
  moved += await moveProposals(db, ws);
  if (moved) await refreshBrainMap(db, ws);
  return moved;
}

/** Open suggestions still on old paths: onto the file they live in now, their changes applied to it as it is. */
async function moveProposals(db, ws) {
  let open;
  try { open = (await rows(db.from('brain_proposals').select(PROPOSAL_COLS).eq('workspace_id', ws).eq('status', 'proposed').limit(500))).filter(p => p.path && legacyTarget(p.path)); }
  catch { return 0; }
  let n = 0;
  for (const p of open.sort((x, y) => String(x.created_at).localeCompare(String(y.created_at)))) {
    const lt = legacyTarget(p.path, p.title);
    const changes = (p.changes ?? []).map(c => {
      // A whole new text for a file that is now a section of a top file goes into that section.
      if (c.change?.replace != null && lt.section) return { ...c, target: { path: lt.path, folder: folderKeyOf(lt.path), kind: 'doc', block: null, blockFile: false, section: lt.section }, change: { body: stripFrontMatter(c.change.replace) } };
      return { ...c, target: retarget(c.target ?? targetOf({ path: p.path })) };
    });
    const cur = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', lt.path).limit(1));
    const there = await first(db.from('brain_proposals').select(PROPOSAL_COLS).eq('workspace_id', ws).eq('path', lt.path).eq('status', 'proposed').limit(1));
    let text = there ? there.body ?? '' : cur?.body ?? '';
    for (const c of changes) text = applyChange(c.target, text, c.change ?? {}, { origin: c.origin ?? p.origin });
    if (there) {
      await rows(db.from('brain_proposals').update({ body: text, changes: [...(there.changes ?? []), ...changes], evidence: { ...(there.evidence ?? {}), ...(p.evidence ?? {}) }, updated_at: now() }).eq('id', there.id));
      await rows(db.from('brain_proposals').update({ status: 'dismissed', reason: clip(`${p.reason ?? ''} (folded into ${lt.path.replace(/^brain\//, '')})`, 400), decided_at: now() }).eq('id', p.id));
    } else if (text === (cur?.body ?? '')) {
      await rows(db.from('brain_proposals').update({ status: 'dismissed', reason: clip(`${p.reason ?? ''} (already in ${lt.path.replace(/^brain\//, '')})`, 400), decided_at: now() }).eq('id', p.id));
    } else {
      await rows(db.from('brain_proposals').update({ path: lt.path, key: lt.path, section: folderKeyOf(lt.path) ?? 'brain', item_id: null, kind: cur ? 'update' : 'new',
        base_body: cur?.body ?? '', body: text, changes, title: changes.find(c => c.target?.block)?.target.block ?? readFile(lt.path, text).title }).eq('id', p.id));
    }
    n++;
  }
  return n;
}

/**
 * Move a workspace's brain into files, idempotently: BRAIN.md, the About us file and competitor pages
 * in place, the ICP mirror, the old items (with their history) and open suggestions, the Objection
 * playbook page when there are no objections, then the map. Safe to run on every read: after the first
 * run only the cheap checks (new pages, the ICP) do anything. -> { ready, moved }
 */
export async function migrateBrain(db, ws) {
  const a = { kind: 'system', userId: null, name: null };
  let root;
  try { root = await first(db.from('workspace_context_files').select('id').eq('workspace_id', ws).eq('path', BRAIN_PATH).limit(1)); }
  catch (e) { if (e?.code === 'brain_not_ready') return { ready: false, moved: 0 }; throw e; }
  let moved = await adoptPages(db, ws);
  // The layout before GET-1416, moved once (before the ICP sync, which writes to the new ICP path).
  if (root) moved += await migrateLayout(db, ws, a);
  // Signals and Message pillars were blocks in MARKET.md and VALUE-PROP.md; now a file each (GET-1472).
  if (root) moved += await moveBlocksToFolders(db, ws, a).catch(e => { console.warn('[brain] block move:', e?.message ?? e); return 0; });
  await syncIcp(db, ws).catch(e => console.warn('[brain] icp sync:', e?.message ?? e));
  if (!root) {
    const { data: w } = await db.from('workspaces').select('name').eq('id', ws).maybeSingle().then(r => r ?? {}, () => ({}));
    const owner = await ownerOf(db, ws);
    if (!owner) return { ready: true, moved };
    await writeRow(db, ws, { path: BRAIN_PATH, body: brainRootText({ company: w?.name ?? null }), title: 'BRAIN' }, a, { note: 'Started', map: false, kind: 'instructions' });
    moved += await migrateItems(db, ws, a);
    moved += await importObjectionPage(db, ws, a);
    moved += await migrateProposals(db, ws);
    moved += await migrateLayout(db, ws, a);
    for (const r of await allRows(db, ws)) await indexLinks(db, ws, r);
    await refreshBrainMap(db, ws);
  } else if (moved) await refreshBrainMap(db, ws);
  return { ready: true, moved };
}

/**
 * Before a read: move in what is new, and accept what the setup research left as suggestions
 * (`writers`: the ICP's, from the API). A read never fails on it. -> ready (the tables are there).
 */
export async function prepareBrain(db, ws, { writers = {}, brainId = null, isDefaultBrain = true, brainName = null } = {}) {
  if (brainId && isDefaultBrain === false) {
    try {
      const root = await first(scopeBrain(db.from('workspace_context_files').select('id').eq('workspace_id', ws).eq('path', BRAIN_PATH), brainId, false).limit(1));
      if (!root) {
        const owner = await ownerOf(db, ws);
        if (owner) {
          await writeRow(db, ws, { path: BRAIN_PATH, body: brainRootText({ company: brainName ?? null }), title: 'BRAIN' }, { kind: 'system', userId: null, name: null }, { note: 'Started', map: false, kind: 'instructions', brainId, isDefaultBrain: false });
          await refreshBrainMap(db, ws, { kind: 'system' }, { brainId, isDefaultBrain: false });
        }
      }
      return true;
    } catch (e) {
      if (e?.code === 'brain_not_ready') return false;
      console.warn('[brain] prepare secondary failed:', e?.message ?? e);
      return true;
    }
  }
  let ready;
  try { ready = (await migrateBrain(db, ws)).ready; }
  catch (e) { if (e?.code === 'brain_not_ready') return false; console.warn('[brain] prepare failed:', e?.message ?? e); return true; }
  if (ready) await acceptSetupProposals(db, ws, { writers }).catch(e => console.warn('[brain] setup accept failed:', e?.message ?? e));
  return ready;
}

export { objectionPageFromBrain } from '../services/objections.mjs';

// ── Matching by meaning, and merging near-duplicates (GET-1429) ──────────────

/**
 * The files of a folder as the matcher reads them, with the new files only suggested so far. Live
 * files only: an archived one is never matched again.
 */
export async function matchEntries(db, ws, folder) {
  const all = (await allRows(db, ws)).filter(r => folderKeyOf(r.path) === folder && !isPersonalPath(r.path));
  const live = all.filter(r => fileOf(r).status !== 'archived');
  const out = live.map(r => matchEntry({ path: r.path, body: r.body ?? '', title: fileOf(r).title, id: r.id }));
  const taken = new Set(all.map(r => r.path));
  for (const p of await listProposals(db, ws, { folder, limit: 500 }).catch(() => [])) {
    if (taken.has(p.path) || out.some(e => e.path === p.path)) continue;
    out.push(matchEntry({ path: p.path, body: p.body ?? '', pending: true }));
  }
  return out;
}

/**
 * Is this input a NEW file in objections/, competitors/ or personas/ that is the same thing as a file
 * the brain has (or a new one already suggested)? Then the input is turned into an addition to that
 * file (match.mjs addToMatch). `judge`: ask() for borderline cases; undefined uses the plugged-in one.
 * -> { input, match: { path, title, how, score, why } | null }
 */
export async function matchNewFile(db, ws, input = {}, actor = {}, { judge = undefined } = {}) {
  const none = { input, match: null };
  if (!input || input.item_id || input.file_id || input.match === false) return none;
  const t = targetOf({ path: input.path ?? null, section: input.section ?? null, title: input.block ?? input.title ?? null, key: input.key ?? null, block: input.block ?? null });
  if (t.error || t.blockFile || t.section || !MATCH_FOLDERS.includes(t.folder)) return none;
  try {
    if (await first(db.from('workspace_context_files').select('id').eq('workspace_id', ws).eq('path', t.path).limit(1))) return none;
    if (await first(db.from('brain_proposals').select('id').eq('workspace_id', ws).eq('path', t.path).eq('status', 'proposed').limit(1))) return none;
  } catch (e) { if (e?.code === 'brain_not_ready') return none; throw e; }
  const entries = await matchEntries(db, ws, t.folder);
  if (!entries.length) return none;
  const ask = judge === undefined ? judgeFor(db, ws, actor) : judge;
  const m = await findMatch(candidateEntry(input, t.path), entries, { judge: ask });
  if (!m) return none;
  return { input: addToMatch(input, m.entry, m), match: { path: m.entry.path, title: m.entry.title, how: m.how, score: m.score ?? null, why: m.why ?? null } };
}

const rowAt = (db, ws, path) => first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('path', path).limit(1));

/**
 * Suggest merging files of one folder into one (Tidy up): a suggestion on the target file whose text
 * is the merged file (merge.mjs), with `fields.merge` = { folder, target, into, sources, title, how }.
 * Not when the target already has a suggestion open (decide that first). -> { proposal } | { skipped }
 */
export async function proposeMerge(db, ws, { folder, target, sources, title = null, how = null, reason = null }, actor = { kind: 'system' }, { at = new Date() } = {}) {
  const a = actorOf(actor);
  const t = await rowAt(db, ws, normPath(target));
  const srcRows = [];
  for (const s of sources ?? []) { const r = await rowAt(db, ws, normPath(s)); if (r && fileOf(r).status !== 'archived' && r.id !== t?.id) srcRows.push(r); }
  if (!t || fileOf(t).status === 'archived' || !srcRows.length) return { skipped: 'nothing_to_merge' };
  if (folderKeyOf(t.path) !== folder || srcRows.some(r => folderKeyOf(r.path) !== folder)) throw new BrainError('one_folder_only');
  if (await first(db.from('brain_proposals').select('id').eq('workspace_id', ws).eq('path', t.path).eq('status', 'proposed').limit(1))) return { skipped: 'open_suggestion', path: t.path };
  const name = clip(title, 160) || fileOf(t).title;
  const want = targetOf({ section: folder, title: name }).path;
  const taken = want && want !== t.path ? await rowAt(db, ws, want) : null;
  const into = want && (!taken || srcRows.some(r => r.id === taken.id)) && !srcRows.some(r => r.path === want) ? want : t.path;
  const body = mergeClusterText({ folder, target: { path: t.path, text: t.body ?? '' }, sources: srcRows.map(r => ({ path: r.path, text: r.body ?? '' })), title: name, into, at });
  const merge = { folder, target: t.path, into, sources: srcRows.map(r => r.path), title: name, how: how ?? null };
  const titles = [fileOf(t).title, ...srcRows.map(r => fileOf(r).title)];
  const why = clip(reason ?? `Merge ${titles.length} files that are the same ${folder.replace(/s$/, '')}: ${titles.map(x => `"${x}"`).join(', ')}${name !== fileOf(t).title ? ` into "${name}"` : ''}`, 400);
  const ev = { counts: { mentions: titles.length } };
  const r = await one(db.from('brain_proposals').insert({
    workspace_id: ws, section: folder, key: t.path, path: t.path, item_id: null, kind: 'update', title: name, body, base_body: t.body ?? '',
    changes: [{ target: { path: t.path, folder, kind: kindOfPath(t.path), block: null, blockFile: false }, change: { merge } , origin: 'tidy' }],
    fields: { merge }, evidence: ev, reason: why, origin: 'tidy', status: 'proposed', created_by: a.userId, created_by_kind: a.kind,
  }).select(PROPOSAL_COLS));
  return { proposal: r };
}

/**
 * Accept a merge suggestion, all of it or nothing: the target gets the merged text (worked out again
 * from the files as they are now, unless the person edited it) and moves to the theme's path when it
 * is free (renameFile: its id, versions and backlinks stay); every file linking to a merged file links
 * to the target; each merged file is archived with its versions ("Merged into ..."), its open
 * suggestions folded onto the target; the map follows. The git repo sync sees a move and deletions.
 * Should a step fail, every file written is put back as it was and the suggestion stays open.
 */
async function acceptMerge(db, ws, p, a, { writers = {}, edits = null, note = null, approvalRecord = null, finalGovernance = null } = {}) {
  const m = p.fields.merge;
  const target = await rowAt(db, ws, p.path);
  if (!target || fileOf(target).status === 'archived') throw new BrainError('merge_stale', 409);
  const sources = [];
  for (const s of m.sources ?? []) { const r = await rowAt(db, ws, s); if (r && fileOf(r).status !== 'archived' && r.id !== target.id) sources.push(r); }
  if (!sources.length) throw new BrainError('merge_stale', 409);
  let into = normPath(m.into) ?? target.path;
  if (into !== target.path) { const there = await rowAt(db, ws, into); if (there && there.id !== target.id) into = target.path; }
  const text = edits?.text != null ? String(edits.text)
    : mergeClusterText({ folder: m.folder, target: { path: target.path, text: target.body ?? '' }, sources: sources.map(r => ({ path: r.path, text: r.body ?? '' })), title: m.title, into });

  // What every file looked like, for putting it back.
  const snap = new Map();
  const keep = (r) => { if (r && !snap.has(r.id)) snap.set(r.id, { id: r.id, path: r.path, body: r.body ?? '' }); };
  keep(target); sources.forEach(keep);
  const touching = await rows(db.from('context_file_links').select('from_file_id').eq('workspace_id', ws).in('to_path', [target.path, ...sources.map(r => r.path)]).limit(1000)).catch(() => []);
  for (const id of new Set(touching.map(e => e.from_file_id))) keep(await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('id', id).limit(1)));
  const folded = [];
  const short = (x) => x.replace(/^brain\//, '');
  try {
    if (into !== target.path) await renameFile(db, ws, target.path, into, a, { proposalId: p.id });
    const row = await writeFile(db, ws, { path: into, text }, a, { writers, note: note ?? `Merged ${sources.map(r => short(r.path)).join(', ')}`, proposalId: p.id, approval: approvalRecord, evidence: p.evidence ?? null, accepted: true });
    for (const src of sources) {
      await relink(db, ws, src.path, into, a, src.id);
      const { meta, body } = parseFile(src.body ?? '');
      await writeRow(db, ws, { id: src.id, path: src.path, body: renderFile({ ...meta, status: 'archived' }, body) }, a, { note: `Merged into ${short(into)}`, map: false });
      await rows(db.from('context_file_links').delete().eq('workspace_id', ws).eq('from_file_id', src.id)).catch(() => null);
      for (const op of await listProposals(db, ws, { path: src.path, limit: 20 })) folded.push(op);
    }
    // Files that linked to two of the merged files now link twice to one: once is enough.
    for (const id of new Set(touching.map(e => e.from_file_id))) {
      const f = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('id', id).limit(1));
      if (!f?.path || f.path === BRAIN_PATH || sources.some(s => s.id === f.id)) continue;
      const next = dedupeRelated(f.path, f.body ?? '');
      if (next !== f.body) await writeRow(db, ws, { id: f.id, path: f.path, body: next }, a, { note: `Links kept after a merge into ${short(into)}`, map: false });
    }
    await refreshBrainMap(db, ws);
    const nextFields = { ...(p.fields ?? {}), ...(finalGovernance ? { governance: finalGovernance } : {}), ...(approvalRecord ? { approval: approvalRecord } : {}) };
    const closed = await one(db.from('brain_proposals').update({ status: 'accepted', fields: nextFields, decided_by: a.userId, decided_at: now(), updated_at: now() }).eq('id', p.id).eq('status', 'proposed').select(PROPOSAL_COLS));
    // The merged files' open suggestions: their changes onto the merged file, then closed.
    for (const op of folded) {
      for (const c of op.changes ?? []) {
        await propose(db, ws, { ...(c.change ?? {}), path: into, item_id: null }, a, { origin: c.origin ?? op.origin ?? 'agent', reason: op.reason, requireEvidence: false, match: false }).catch(() => null);
      }
      await rows(db.from('brain_proposals').update({ status: 'dismissed', reason: clip(`${op.reason ?? ''} (folded into ${short(into)})`, 400), decided_at: now() }).eq('id', op.id)).catch(() => null);
    }
    return { proposal: closed ?? { ...p, status: 'accepted' }, file: fileOf(row), merged: { into, archived: sources.map(r => r.path) } };
  } catch (e) {
    // Put every file back the way it was, then say so.
    for (const s of [...snap.values()].reverse()) {
      try {
        const cur = await first(db.from('workspace_context_files').select(FILE_COLS).eq('workspace_id', ws).eq('id', s.id).limit(1));
        if (!cur || (cur.path === s.path && cur.body === s.body)) continue;
        if (cur.path !== s.path) await rows(db.from('workspace_context_files').update({ path: s.path }).eq('workspace_id', ws).eq('id', s.id));
        await writeRow(db, ws, { id: s.id, path: s.path, body: s.body }, a, { note: 'Merge undone: it did not finish', map: false, before: cur.body ?? '' });
      } catch (err) { console.warn('[brain] merge rollback:', s.path, err?.message ?? err); }
    }
    await rows(db.from('brain_proposals').update({ path: target.path, key: target.path }).eq('id', p.id)).catch(() => null);
    await refreshBrainMap(db, ws).catch(() => null);
    console.warn('[brain] merge failed:', e?.message ?? e);
    throw e instanceof BrainError ? e : new BrainError('merge_failed', 500);
  }
}

// ── Archive suggestions (GET-1744) ──────────────────────────────────────────

/**
 * Suggest taking files out of the brain: one suggestion for them all, with `fields.archive` = { paths,
 * titles } and the reason, on the first file that has no suggestion open (one open suggestion per
 * file). Its diff is that file's text going away. Fixed files (BRAIN.md, COMPANY.md, the ICP), someone's
 * own file, a missing or already archived file, or one another archive suggestion covers are left out
 * and named in `left_out`. -> { proposal, left_out } | { skipped, left_out }
 */
export async function proposeArchive(db, ws, { paths = [], reason = null } = {}, actor = { kind: 'agent' }) {
  const a = actorOf(actor);
  const why = clip(reason, 400);
  if (!why) throw new BrainError('reason_required');
  const want = [...new Set((Array.isArray(paths) ? paths : [paths]).map(x => normPath(x)).filter(Boolean))].slice(0, 50);
  if (!want.length) throw new BrainError('paths_required');
  const open = await listProposals(db, ws, { limit: 500 });
  const covered = new Set(open.flatMap(p => p.fields?.archive?.paths ?? []));
  const busy = new Set(open.map(p => p.path));
  const take = [], leftOut = [];
  for (const p of want) {
    if (isFixedPath(p) || isPersonalPath(p)) { leftOut.push({ path: p, why: 'fixed_file' }); continue; }
    const r = await rowAt(db, ws, p);
    if (!r) { leftOut.push({ path: p, why: 'not_found' }); continue; }
    if (fileOf(r).status === 'archived') { leftOut.push({ path: p, why: 'already_archived' }); continue; }
    if (covered.has(p)) { leftOut.push({ path: p, why: 'already_suggested' }); continue; }
    take.push(r);
  }
  if (!take.length) return { skipped: 'nothing_to_archive', left_out: leftOut };
  const head = take.find(r => !busy.has(r.path));
  if (!head) return { skipped: 'open_suggestion', left_out: [...leftOut, ...take.map(r => ({ path: r.path, why: 'open_suggestion' }))] };
  const archive = { paths: [head, ...take.filter(r => r.id !== head.id)].map(r => r.path), titles: take.map(r => fileOf(r).title) };
  const title = take.length === 1 ? `Archive ${fileOf(head).title}` : `Archive ${take.length} files`;
  const r = await one(db.from('brain_proposals').insert({
    workspace_id: ws, section: folderKeyOf(head.path) ?? 'brain', key: head.path, path: head.path, item_id: null, kind: 'update', title,
    body: '', base_body: head.body ?? '', changes: [{ target: { path: head.path, folder: folderKeyOf(head.path) ?? null }, change: { archive }, origin: 'agent' }],
    fields: { archive }, evidence: {}, reason: why, origin: a.kind === 'person' ? 'person' : 'agent', status: 'proposed', created_by: a.userId, created_by_kind: a.kind,
  }).select(PROPOSAL_COLS));
  return { proposal: r, left_out: leftOut };
}

/**
 * Accept an archive suggestion, all of it or nothing: every file it names is archived (a version noted
 * "Archived: <reason>"); if one fails, the ones already archived are restored. A file archived or
 * gone since is passed over. -> { proposal, file: null, archived: [paths] }
 */
async function acceptArchive(db, ws, p, a, { writers = {}, note = null, approvalRecord = null, finalGovernance = null } = {}) {
  const paths = [...new Set([p.path, ...(p.fields.archive.paths ?? [])].filter(Boolean))];
  const done = [];
  const label = note ?? clip(`Archived${p.reason ? `: ${p.reason}` : ''}`, 200);
  try {
    for (const path of paths) {
      const r = await rowAt(db, ws, path);
      if (!r || fileOf(r).status === 'archived') continue;
      await archiveFile(db, ws, path, a, { writers, note: label, proposalId: p.id, keep: p.id });
      done.push(path);
    }
  } catch (e) {
    for (const path of done.reverse()) await restoreFile(db, ws, path, a, { writers }).catch(err => console.warn('[brain] archive rollback:', path, err?.message ?? err));
    console.warn('[brain] archive failed:', e?.message ?? e);
    throw e instanceof BrainError ? e : new BrainError('archive_failed', 500);
  }
  const nextFields = { ...(p.fields ?? {}), ...(finalGovernance ? { governance: finalGovernance } : {}), ...(approvalRecord ? { approval: approvalRecord } : {}) };
  const closed = await one(db.from('brain_proposals').update({ status: 'accepted', fields: nextFields, decided_by: a.userId, decided_at: now(), updated_at: now() }).eq('id', p.id).eq('status', 'proposed').select(PROPOSAL_COLS));
  return { proposal: closed ?? { ...p, status: 'accepted', fields: nextFields }, file: null, archived: done };
}
