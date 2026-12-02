// Tidy up the GTM Brain (GET-1429): one file per underlying thing.
//
// On demand (MCP `brain { action: "tidy" }`, "Tidy up" in the Brain's "…" menu), per folder
// (objections/, competitors/, personas/): which files are the same underlying thing said in other
// words? Each group becomes ONE suggested merge (files.mjs proposeMerge): the file with the most
// behind it is kept, named by the theme ("We can do this with tools we have"), the others merged
// into it and archived when a person accepts. Nothing changes until then.
//
// HOW IT GROUPS (match.mjs has the thresholds):
//   - sure pairs: the same name or a phrasing one lists, or embeddings at MATCH.same or above;
//   - the judge (the workspace's AI source) sees the folder's files, numbered, with the pairs the
//     embeddings or the words flag, and answers with groups and a theme for each; a group counts at
//     MATCH.sure confidence or above. One call per folder.
//   - no judge or no answer: the sure pairs only, named after the kept file.
// Files across folders are never merged (a competitor and an objection about it are two things);
// pairs that are close across folders but not linked are listed as `related` for the caller.

import { MATCH_FOLDERS, MATCH, matchEntry, nameMatch, vectorsOf, cosine, wordScore, judgeFor } from './match.mjs';
import { listFiles, listProposals, proposeMerge } from './files.mjs';

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const NOUN = { objections: 'objection', competitors: 'competitor', personas: 'persona' };

/** How much a file has behind it: its counts, its quote lines, its length. The most is kept. Pure. */
export function weightOf(file) {
  const f = file.fields ?? {};
  const n = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const c = file.evidence?.counts ?? {};
  const quotes = (String(file.content ?? file.body ?? '').match(/^\s*[-*]\s+[“"]/gm) ?? []).length;
  return n(f.raised) * 10 + n(f.mentions) * 10 + n(f.deals) * 20 + n(c.mentions) + n(c.calls) * 3 + n(c.accounts) * 5 + quotes * 4 + String(file.content ?? '').length / 1000;
}

/** Union-find groups from pairs over n items: [[i, j, ...]] of two or more. Pure. */
export function groupsOf(n, pairs) {
  const up = Array.from({ length: n }, (_, i) => i);
  const find = (i) => (up[i] === i ? i : (up[i] = find(up[i])));
  for (const [a, b] of pairs) up[find(a)] = find(b);
  const by = new Map();
  for (let i = 0; i < n; i++) { const r = find(i); by.set(r, [...(by.get(r) ?? []), i]); }
  return [...by.values()].filter(g => g.length > 1);
}

/** What the judge is asked for a folder: group the same ones, name each group's theme. Pure. */
export function tidyPrompt(folder, entries, hints = []) {
  const noun = NOUN[folder] ?? 'entry';
  const system = `You keep a company's GTM Brain tidy: one file per underlying ${noun}. Group the files that are the same underlying ${noun} said in other words, and name each group. ` +
    (folder === 'objections' ? 'Two objections are one when the same answer handles both ("Why not just point Claude at our files" and "Copilot already searches our files" are both "We can do this with tools we have"). Name a group by its theme, short, in the buyer\'s terms: "Price", "Data privacy", "No proof yet", "Unclear outcome", "We can do this with tools we have". Different worries stay apart even when raised on the same call (price is not privacy). '
      : folder === 'competitors' ? 'Two files are one when they are the same company or product, or one is a category file that already covers the other. Name the group by the company or category. '
        : 'Two personas are one when they are the same buyer role with the same job and problems. Name the group by the role. ') +
    'Leave a file alone when unsure: a wrong merge hides a real one. Answer with JSON only: {"groups":[{"files":[<numbers>],"title":"<theme>","confidence":<0 to 1>,"why":"<one short line>"}]} with only groups of two or more files; {"groups":[]} when none.';
  const line = (e, i) => `${i + 1}. ${e.title}${e.aliases.length ? ` (also said as: ${e.aliases.slice(0, 4).map(a => clip(a, 100)).join(' | ')})` : ''}${e.lead ? `: ${clip(e.lead, 220)}` : ''}`;
  const prompt = `The ${folder} files:\n${entries.map(line).join('\n')}${hints.length ? `\n\nPairs that look close (by meaning or words): ${hints.map(([a, b]) => `${a + 1}+${b + 1}`).join(', ')}` : ''}`;
  return { system, prompt };
}

/** The judge's groups: [{ files: [index], title, confidence, why }], only valid ones. Pure. */
export function parseTidy(text, n) {
  const raw = String(text ?? '');
  const a = raw.indexOf('{'), b = raw.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  let v;
  try { v = JSON.parse(raw.slice(a, b + 1)); } catch { return null; }
  if (!Array.isArray(v?.groups)) return null;
  const used = new Set();
  const out = [];
  for (const g of v.groups) {
    const files = [...new Set((g?.files ?? []).map(Number).filter(i => Number.isInteger(i) && i >= 1 && i <= n).map(i => i - 1))].filter(i => !used.has(i));
    if (files.length < 2) continue;
    files.forEach(i => used.add(i));
    out.push({ files, title: clip(g.title, 120) || null, confidence: Math.max(0, Math.min(1, Number(g.confidence) || 0)), why: clip(g.why, 200) || null });
  }
  return out;
}

/**
 * The groups of one folder's files: [{ files: [entry], title, how, confidence, why }]. `entries` as
 * matchEntry reads them; `judge`: ask() or null. Pure but for the embedding and the judge.
 */
export async function clusterFolder(folder, entries, { judge = null, embed = undefined } = {}) {
  if (entries.length < 2) return { groups: [], pairs: [] };
  const vecs = await vectorsOf(entries.map(e => e.text), embed);
  const pairs = [], sure = [], hints = [];
  for (let i = 0; i < entries.length; i++) for (let j = i + 1; j < entries.length; j++) {
    const cos = vecs ? cosine(vecs[i], vecs[j]) : null;
    const words = wordScore(entries[i], entries[j]);
    const named = !!nameMatch(entries[i], [entries[j]]) || !!nameMatch(entries[j], [entries[i]]);
    pairs.push({ a: entries[i].path, b: entries[j].path, cos: cos == null ? null : Math.round(cos * 100) / 100, words: Math.round(words * 100) / 100, named });
    if (named || (cos != null && cos >= MATCH.same)) sure.push([i, j]);
    else if ((cos != null && cos >= MATCH.maybe) || words >= MATCH.words) hints.push([i, j]);
  }
  let judged = null;
  if (typeof judge === 'function') {
    const { system, prompt } = tidyPrompt(folder, entries, [...sure, ...hints]);
    judged = parseTidy(await Promise.resolve(judge({ system, prompt, feature: 'brain-tidy', max_tokens: 900 })).catch(() => null), entries.length);
  }
  const accepted = (judged ?? []).filter(g => g.confidence >= MATCH.sure);
  const links = [...sure];
  for (const g of accepted) for (let k = 1; k < g.files.length; k++) links.push([g.files[0], g.files[k]]);
  const groups = groupsOf(entries.length, links).map(idx => {
    const g = accepted.find(x => x.files.some(i => idx.includes(i))) ?? null;
    const how = g ? 'judge' : 'name or meaning';
    return { files: idx.map(i => entries[i]), title: g?.title ?? null, how, confidence: g?.confidence ?? 1, why: g?.why ?? null };
  });
  return { groups, pairs, judged: judged != null, rejected: (judged ?? []).filter(g => g.confidence < MATCH.sure).map(g => ({ files: g.files.map(i => entries[i].path), title: g.title, confidence: g.confidence, why: g.why })) };
}

/**
 * Tidy the brain: per folder, the groups of files that are the same, each a suggested merge.
 * `folders`: which (all three by default); `preview`: work it out, suggest nothing. `judge`: ask() |
 * null | undefined (the plugged-in one). -> { folders: [{ folder, groups: [{ title, target, into?,
 * sources, how, confidence, why, proposal_id?, skipped? }], rejected }], related, suggested }
 */
export async function tidyBrain(db, ws, actor = { kind: 'system' }, { folders = MATCH_FOLDERS, preview = false, judge = undefined, embed = undefined } = {}) {
  const ask = judge === undefined ? judgeFor(db, ws, actor) : judge;
  const files = await listFiles(db, ws, {});
  const open = await listProposals(db, ws, { limit: 500 }).catch(() => []);
  const out = { folders: [], related: [], suggested: 0 };
  const byFolder = {};
  for (const folder of folders.filter(f => MATCH_FOLDERS.includes(f))) {
    const fs = files.filter(f => f.folder === folder && f.status !== 'archived');
    const entries = fs.map(f => ({ ...matchEntry({ path: f.path, body: f.body, title: f.title, id: f.id }), file: f }));
    byFolder[folder] = entries;
    const { groups, rejected = [] } = await clusterFolder(folder, entries, { judge: ask, embed });
    const rows = [];
    for (const g of groups) {
      const ranked = [...g.files].sort((x, y) => weightOf(y.file) - weightOf(x.file) || String(x.file.created_at ?? '').localeCompare(String(y.file.created_at ?? '')));
      const target = ranked[0], sources = ranked.slice(1);
      const title = g.title || target.title;
      const row = { title, target: target.path, sources: sources.map(s => s.path), how: g.how, confidence: g.confidence, why: g.why };
      if (open.some(p => p.path === target.path)) { rows.push({ ...row, skipped: 'open_suggestion' }); continue; }
      if (!preview) {
        const r = await proposeMerge(db, ws, { folder, target: target.path, sources: row.sources, title, how: g.how }, actor);
        if (r.proposal) { row.proposal_id = r.proposal.id; row.into = r.proposal.fields?.merge?.into ?? null; out.suggested++; } else row.skipped = r.skipped;
      }
      rows.push(row);
    }
    out.folders.push({ folder, files: entries.length, groups: rows, rejected });
  }
  // Close across folders, not merged: a competitor and the objection about it. Listed when they don't link.
  if (byFolder.competitors?.length && byFolder.objections?.length) {
    const all = [...byFolder.competitors, ...byFolder.objections];
    const vecs = await vectorsOf(all.map(e => e.text), embed);
    for (const [i, c] of byFolder.competitors.entries()) for (const [j, o] of byFolder.objections.entries()) {
      const cos = vecs ? cosine(vecs[i], vecs[byFolder.competitors.length + j]) : null;
      const shared = wordScore({ title: c.title, aliases: c.aliases }, { title: o.title, aliases: [] });
      if ((cos ?? 0) < MATCH.maybe && shared < 0.5) continue;
      const linked = (c.file.links ?? []).some(l => l.path === o.path) || (o.file.links ?? []).some(l => l.path === c.path);
      out.related.push({ a: c.path, b: o.path, cos: cos == null ? null : Math.round(cos * 100) / 100, linked });
    }
  }
  return out;
}
