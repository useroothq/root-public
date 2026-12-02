// Merging near-duplicate brain files into one (GET-1429), the pure half.
//
// Tidy up (tidy.mjs) finds files in one folder that are the same underlying thing ("Why not just
// point Claude at our files" and "Copilot already searches our files") and suggests ONE file for
// them, named by the theme ("We can do this with tools we have"). This builds that file's text:
//
//   - the target (the file with the most behind it) is the base; its title becomes the theme, and
//     its path follows the title when that path is free (the file keeps its id and versions);
//   - every other file's title, and the target's old one, become lines under the kind's alias
//     field ("What they say" for an objection, "Also called" for a competitor, "Titles" for a persona);
//   - every section of every source is added to the same section of the target, line by line, each
//     line keeping its own source and date, nothing said twice; an opening paragraph the target does
//     not have is added after its own;
//   - counts are added up (raised, mentions, deals, calls, emails, won, lost; accounts: the largest),
//     sources joined, the best status and trend kept;
//   - Related joins every source's links, rewritten to resolve from the merged file, without links
//     between the merged files themselves.
// Accepting the suggestion (files.mjs acceptMerge) writes this, rewrites every link to the old files
// and archives them, versions kept.

import { parseFile, renderFile, splitSections, joinSections, rewriteLinks, linksOf, withoutSource, sameClaim, slug, HYPOTHESIS, titleOf, dayLabel } from './markdown.mjs';
import { ALIAS_FIELD } from './match.mjs';

const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const ALIAS_LABEL = { objections: 'What they say', competitors: 'Also called', personas: 'Titles' };
const SUM = ['raised', 'mentions', 'deals'];
const COUNT_SUM = ['calls', 'emails', 'deals', 'mentions', 'won', 'lost'];
const sameHead = (a, b) => slug(a) === slug(b);
const isRel = (h) => sameHead(h, 'Related');
const isEv = (h) => sameHead(h, 'Evidence');
const num = (v) => (v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const bullet = (l) => /^\s*[-*]\s+(.*)$/.exec(l)?.[1] ?? null;

/** Lines of `add` not already in `have` (a bullet the same claim, a paragraph already there), appended. Pure. */
function mergeLines(have, add) {
  const out = String(have ?? '').replace(/\s+$/, '');
  const lines = out ? out.split('\n') : [];
  const bulletsHave = lines.map(bullet).filter(Boolean);
  const extra = [];
  for (const block of String(add ?? '').split(/\n(?=\s*[-*]\s)|\n\s*\n/)) {
    const b = block.replace(/\s+$/, '');
    if (!b.trim()) continue;
    const first = bullet(b.split('\n')[0]);
    if (first != null) {
      if (bulletsHave.some(h => sameClaim(first, h) && sameClaim(h, first)) || extra.some(e => bullet(e.split('\n')[0]) === first)) continue;
      if (/^Accounts?:/i.test(first)) continue;   // the accounts line is joined on its own
      extra.push(b);
    } else if (!out.includes(withoutSource(b).slice(0, 120)) && b.trim() !== HYPOTHESIS) extra.push(`\n${b.trim()}\n`);
  }
  return [out, ...extra].filter(Boolean).join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** The "- Accounts: a, b" lines of several Evidence sections as one. Pure. */
function accountsLine(texts) {
  const all = [];
  for (const t of texts) for (const l of String(t ?? '').split('\n')) {
    const m = /^\s*[-*]\s+Accounts?:\s*(.+)$/i.exec(l);
    if (m) for (const a of m[1].split(/\s*,\s*/)) if (a && !all.some(x => x.toLowerCase() === a.toLowerCase())) all.push(a);
  }
  return all.length ? `- Accounts: ${all.slice(0, 30).join(', ')}` : null;
}

/**
 * The merged file's text. `folder`: objections | competitors | personas. `target`: { path, text } the
 * base file; `sources`: [{ path, text }] the files merged into it; `title`: the merged file's title
 * (the theme); `into`: where it lives after (the target's path, or the theme's when free). Pure.
 */
export function mergeClusterText({ folder, target, sources = [], title = null, into = null, at = new Date() }) {
  const dest = into ?? target.path;
  const cluster = new Set([target.path, dest, ...sources.map(s => s.path)]);
  const rel = (p, text) => rewriteLinks(text, { from: dest, fromBefore: p, oldPath: p, newPath: dest });
  const t = parseFile(rel(target.path, target.text));
  const srcs = sources.map(s => ({ path: s.path, ...parseFile(rel(s.path, s.text)) }));
  const oldTitle = titleOf(target.path, t.meta, t.body);
  const name = clip(title, 160) || oldTitle;
  const meta = { ...t.meta, title: name };

  // Numbers: added up; enums: the strongest; dates: the latest.
  for (const k of SUM) {
    const vals = [t.meta[k], ...srcs.map(s => s.meta[k])].map(num);
    // A count the target writes in words ("1 prospect call") stays as it is.
    if (vals.some(v => v != null) && (num(t.meta[k]) != null || t.meta[k] == null)) meta[k] = vals.reduce((n, v) => n + (v ?? 0), 0);
  }
  const all = [t, ...srcs];
  if (all.some(x => x.meta.status === 'proven')) meta.status = 'proven';
  if (all.some(x => x.meta.trend === 'rising')) meta.trend = 'rising';
  const seen = all.map(x => x.meta.last_seen).filter(Boolean).map(String).sort();
  if (seen.length) meta.last_seen = seen[seen.length - 1];
  const counts = { ...(t.meta.evidence && typeof t.meta.evidence === 'object' ? t.meta.evidence : {}) };
  for (const s of srcs) {
    const c = s.meta.evidence && typeof s.meta.evidence === 'object' ? s.meta.evidence : {};
    for (const [k, v] of Object.entries(c)) {
      const n = num(v);
      if (n == null) continue;
      const had = num(counts[k]) ?? 0;
      counts[k] = COUNT_SUM.includes(k) ? had + n : Math.max(had, n);
    }
  }
  if (Object.keys(counts).length) meta.evidence = counts;
  const srcList = [...(Array.isArray(t.meta.sources) ? t.meta.sources : [])];
  for (const s of srcs) for (const x of Array.isArray(s.meta.sources) ? s.meta.sources : []) if (!srcList.includes(x) && srcList.length < 20) srcList.push(x);
  if (srcList.length) meta.sources = srcList;

  // Sections: the target's, with each source's added line by line.
  const parts = splitSections(t.body);
  parts.head = parts.head.replace(/^#\s+.+$/m, `# ${name}`);
  if (!/^#\s/m.test(parts.head)) parts.head = `# ${name}\n\n${parts.head}`.trim();
  const sectionNamed = (h) => {
    let sec = parts.sections.find(x => sameHead(x.heading, h));
    if (sec) return sec;
    sec = { heading: h, text: '' };
    const at = parts.sections.findIndex(x => isRel(x.heading) || isEv(x.heading));
    at < 0 ? parts.sections.push(sec) : parts.sections.splice(at, 0, sec);
    return sec;
  };
  for (const s of srcs) {
    const sp = splitSections(s.body);
    const lead = sp.head.replace(/^#\s+.+$/m, '').trim();
    if (lead) parts.head = mergeLines(parts.head, lead);
    for (const sec of sp.sections) {
      if (isRel(sec.heading)) continue;
      const into = sectionNamed(sec.heading);
      into.text = mergeLines(into.text, sec.text);
    }
  }
  // The other names: the target's old title and every source's, under the kind's alias field.
  const label = ALIAS_LABEL[folder];
  if (label) {
    const names = [oldTitle !== name ? oldTitle : null, ...srcs.map(s => titleOf(s.path, s.meta, s.body))].filter(Boolean);
    const sec = sectionNamed(label);
    const have = sec.text.split('\n').map(bullet).filter(Boolean).map(withoutSource);
    const add = names.filter(n => !sameHead(n, name) && !have.some(h => h.toLowerCase().includes(n.toLowerCase())));
    if (add.length) sec.text = [sec.text.trim(), ...add.map(n => `- ${n} (merged, ${dayLabel(at)})`)].filter(Boolean).join('\n');
  }
  // Evidence: one accounts line.
  const ev = parts.sections.find(x => isEv(x.heading));
  if (ev) {
    const acc = accountsLine([ev.text, ...srcs.map(s => splitSections(s.body).sections.find(x => isEv(x.heading))?.text)]);
    const rest = ev.text.split('\n').filter(l => !/^\s*[-*]\s+Accounts?:/i.test(l));
    ev.text = [...rest, acc].filter(Boolean).join('\n').trim();
  }
  // Related: every link once, none to the merged files.
  const relLines = [];
  const linked = new Set();
  for (const text of [splitSections(t.body).sections.find(x => isRel(x.heading))?.text, ...srcs.map(s => splitSections(s.body).sections.find(x => isRel(x.heading))?.text)]) {
    for (const l of String(text ?? '').split('\n')) {
      if (!l.trim()) continue;
      const to = linksOf(dest, l).map(x => x.path);
      if (to.some(p => cluster.has(p))) continue;
      const k = to.join('|') || l.trim();
      if (linked.has(k)) continue;
      linked.add(k);
      relLines.push(l);
    }
  }
  const relSec = parts.sections.find(x => isRel(x.heading));
  if (relLines.length) { if (relSec) relSec.text = relLines.join('\n'); else sectionNamed('Related').text = relLines.join('\n'); }
  else if (relSec) parts.sections.splice(parts.sections.indexOf(relSec), 1);
  // Keep Related then Evidence at the end.
  parts.sections.sort((a, b) => (isEv(a.heading) ? 2 : isRel(a.heading) ? 1 : 0) - (isEv(b.heading) ? 2 : isRel(b.heading) ? 1 : 0));
  meta.updated = new Date(at).toISOString().slice(0, 10);
  if (folder && !meta.section) meta.section = folder;
  return renderFile(meta, joinSections(parts));
}

/** A file's text with repeated Related lines to the same file dropped (after links were rewritten to one place). Pure. */
export function dedupeRelated(path, text) {
  const { meta, body } = parseFile(text);
  const parts = splitSections(body);
  const sec = parts.sections.find(x => isRel(x.heading));
  if (!sec) return text;
  const seen = new Set();
  const lines = sec.text.split('\n').filter(l => {
    const to = linksOf(path, l).map(x => x.path).filter(p => p !== path);
    if (!to.length) return true;
    const k = to.join('|');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const next = lines.join('\n');
  if (next === sec.text) return text;
  sec.text = next;
  const hasFm = /^---\r?\n/.test(String(text));
  return hasFm ? renderFile(meta, joinSections(parts)) : `${joinSections(parts)}\n`;
}

