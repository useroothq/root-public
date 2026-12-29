// Reading the GTM Brain by section, for the things that act on it (GET-1520).
//
// WHY THIS EXISTS. listItems/itemsOf only know the four legacy kinds (persona, objection,
// competitor, overview). Every section added since — signals, pillars, keywords, voice — came back
// EMPTY through them, so anything that read the Brain that way silently got nothing: a Play asking
// for the Voice got none (GET-1513 shipped that way), and there was no way for a search to start
// from the Signals the Brain was set up with. This reads the files themselves (listFiles), which
// carry their parsed fields, so a section is readable the moment it has a file.
//
// Where each section lives (markdown.mjs owns the layout; this follows it):
//   signals, pillars, personas, objections, competitors   one file each, under brain/<folder>/
//   voice                                                 VOICE.md, its text
//   keywords                                              "### <keyword>" blocks under "## Keywords" in MARKET.md
//   market                                                MARKET.md, its text
//
// Archived files are never read. A hypothesis is: it is what the Brain believes until a person
// changes it, and acting on it is how it gets tested.

import { listFiles } from './files.mjs';
import { splitSections, parseFile, VOICE_PATH, MARKET_PATH, COMPANY_PATH, VALUE_PROP_PATH, ICP_PATH } from './markdown.mjs';

const KIND_OF = { signals: 'signal', pillars: 'pillar', personas: 'persona', objections: 'objection', competitors: 'competitor' };
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1)}…` : t; };
const list = (v) => (Array.isArray(v) ? v : v == null || v === '' ? [] : [v]).map((x) => String(x).trim()).filter(Boolean);
const stripFront = (md) => String(md ?? '').replace(/^---\n[\s\S]*?\n---\n?/, '').trim();

/** The keyword blocks of MARKET.md's text: [{ title, fields: { intent?, where? } }]. Pure. */
export function keywordBlocks(content) {
  const kw = splitSections(stripFront(content), 2).sections.find((s) => s.heading.trim().toLowerCase() === 'keywords');
  if (!kw) return [];
  return splitSections(kw.text, 3).sections.map((b) => {
    const fields = {};
    for (const line of b.text.split('\n')) {
      const m = /^\s*[-*]\s+\*\*(.+?):\*\*\s*(.+?)\s*(\([^()]*\))?\s*$/.exec(line);
      if (m) fields[m[1].trim().toLowerCase()] = m[2].trim();
    }
    return { title: b.heading.trim(), fields };
  }).filter((b) => b.title);
}

/**
 * One Brain section as [{ title, path, fields, text }], live files only. Never throws: a Brain with
 * no tables yet, or none of this section, is an empty list.
 */
export async function brainSection(db, ws, section) {
  let files;
  try { files = await listFiles(db, ws, {}, { archived: true }); } catch { return []; }
  const live = (files ?? []).filter((f) => f && f.status !== 'archived');
  // What we are and what we sell (GET-1532): a company search must know this to tell a buyer of it
  // from a seller of it.
  const TOP = { company: COMPANY_PATH, 'value-prop': VALUE_PROP_PATH };
  if (TOP[section]) {
    const f = live.find((x) => x.path === TOP[section]);
    const text = stripFront(f?.content ?? f?.body).replace(/^#\s+.*\n+/, '').trim();
    return f && text ? [{ title: f.title ?? section, path: f.path, fields: {}, text }] : [];
  }
  if (section === 'voice') {
    const f = live.find((x) => x.path === VOICE_PATH);
    const text = stripFront(f?.content ?? f?.body).replace(/^#\s+.*\n+/, '').trim();
    return f && text ? [{ title: f.title ?? 'Voice', path: f.path, fields: {}, text }] : [];
  }
  if (section === 'keywords') {
    const f = live.find((x) => x.path === MARKET_PATH);
    return f ? keywordBlocks(f.content ?? f.body).map((b) => ({ title: b.title, path: f.path, fields: b.fields, text: '' })) : [];
  }
  if (section === 'market') {
    const f = live.find((x) => x.path === MARKET_PATH);
    const text = stripFront(f?.content ?? f?.body).replace(/^#\s+.*\n+/, '').trim();
    return f && text ? [{ title: f.title ?? 'Market', path: f.path, fields: {}, text }] : [];
  }
  const kind = KIND_OF[section];
  if (!kind) return [];
  return live.filter((f) => f.kind === kind).map((f) => {
    const fields = f.fields ?? {};
    // A signal's or a pillar's body is its fields written out again, with a source on every line.
    // The fields alone say it once; the body is kept only when there are no fields to say it.
    const text = Object.keys(fields).length ? ''
      : stripFront(f.content ?? f.body).replace(/^#\s+.*\n+/, '').replace(/^This is a hypothesis[^\n]*\n*/m, '').trim();
    return { title: f.title ?? null, path: f.path, fields, text };
  }).filter((x) => x.title);
}

/** The Brain's Signals as search material: [{ title, type, look_for: [], why }]. */
export async function brainSignals(db, ws) {
  return (await brainSection(db, ws, 'signals')).map((s) => ({
    title: s.title,
    type: String(s.fields.type ?? 'other'),
    look_for: list(s.fields.look_for).slice(0, 8),
    why: s.fields.why ? clip(s.fields.why, 200) : null,
  }));
}

/** The phrases to search for, from the Brain: each signal's look_for (or its title), then the keywords. Deduplicated, capped. */
export async function brainSearchPhrases(db, ws, { max = 10 } = {}) {
  const seen = new Set(), out = [];
  const add = (p) => { const t = clip(p, 80); const k = t.toLowerCase(); if (t && !seen.has(k) && out.length < max) { seen.add(k); out.push(t); } };
  for (const s of await brainSignals(db, ws)) { if (s.look_for.length) s.look_for.forEach(add); else add(s.title); }
  for (const k of await brainSection(db, ws, 'keywords')) add(k.title);
  return out;
}

/** The companies we compete with, as names to keep out of a search: each one's title and what else
 *  it is called. Lower-cased, deduplicated. (GET-1532) */
export async function brainCompetitorNames(db, ws) {
  const out = new Set();
  for (const c of await brainSection(db, ws, 'competitors')) {
    for (const n of [c.title, ...list(c.fields.aliases)]) { const k = String(n ?? '').trim().toLowerCase(); if (k.length > 1) out.add(k); }
  }
  return [...out];
}

/** The Brain's personas as job titles to look for: [{ persona, titles: [] }], in the Brain's order.
 *  A persona with no titles written down is searched by its own name. (GET-1534) */
export async function brainPersonaTitles(db, ws) {
  return (await brainSection(db, ws, 'personas'))
    .map((p) => ({ persona: p.title, titles: (list(p.fields.titles).length ? list(p.fields.titles) : [p.title]).slice(0, 20) }))
    .filter((p) => p.titles.length);
}

/**
 * The ICP's segments (GET-1551): every live file in icp/ but core.md, each one group of companies we sell to.
 * -> [{ slug, title, path, fields: { industries?, headcount?, countries?, disqualifiers?, buyers?,
 * signals? }, headcount: { min, max } | null, text }]. Empty when the ICP is one profile.
 */
export async function brainSegments(db, ws) {
  let files;
  try { files = await listFiles(db, ws, {}, { archived: true }); } catch { return []; }
  return (files ?? [])
    .filter((f) => f && f.status !== 'archived' && typeof f.path === 'string' && f.path.startsWith('brain/icp/') && f.path !== ICP_PATH)
    .map((f) => {
      const slug = f.path.slice('brain/icp/'.length).replace(/\.md$/i, '');
      const fields = f.fields ?? {};
      return { slug, title: f.title ?? slug, path: f.path, fields, headcount: headcountRange(fields.headcount ?? f.title), text: stripFront(f.content ?? f.body).replace(/^#\s+.*\n+/, '').trim() };
    })
    .filter((s) => s.text || Object.keys(s.fields).length);
}

/** A headcount range from words: "5-20", "20 to 80", "1,000+", "under 50". -> { min, max } | null. Pure. */
export function headcountRange(text) {
  const t = String(text ?? '').replace(/(\d),(\d{3})/g, '$1$2').toLowerCase();
  let m = /(\d+)\s*(?:-|–|—|to)\s*(\d+)/.exec(t);
  if (m) { const a = Number(m[1]), b = Number(m[2]); return a <= b ? { min: a, max: b } : null; }
  m = /(\d+)\s*\+/.exec(t) ?? /(?:over|more than|at least|above)\s+(\d+)/.exec(t);
  if (m) return { min: Number(m[1]), max: Infinity };
  m = /(?:under|fewer than|less than|below|up to)\s+(\d+)/.exec(t);
  if (m) return { min: 0, max: Number(m[1]) };
  return null;
}

/**
 * How to talk to the leads in these rows, per segment x buyer (GET-1554): for each segment the rows
 * name, why that segment buys; for each buyer (the persona that found them, row.found_as), their
 * problems, how they buy and their words; and the pillars aimed at that buyer or segment. Text for
 * a writer, or null when no row names a segment or persona the Brain has.
 */
export async function brainCellsText(db, ws, rows = [], { budget = 5000 } = {}) {
  const want = new Map();   // segment title -> Set(persona)
  for (const r of rows ?? []) {
    const seg = typeof r?.segment === 'string' ? r.segment.trim() : '';
    const per = typeof r?.found_as === 'string' && r.found_as !== 'Asked titles' ? r.found_as.trim() : '';
    if (!seg && !per) continue;
    if (!want.has(seg)) want.set(seg, new Set());
    if (per) want.get(seg).add(per);
  }
  if (!want.size) return null;
  const norm = (t) => String(t ?? '').trim().toLowerCase();
  const [segs, personas, pillars] = await Promise.all([brainSegments(db, ws), brainSection(db, ws, 'personas'), brainSection(db, ws, 'pillars')]);
  // A pillar the learning loops proved for this buyer or segment (its How it lands says "Proven with …", GET-1595) leads.
  const provenFor = (p, names) => list(p.fields.lands).some((l) => { const m = /^Proven with (.+?):\s+\d/i.exec(l); return !!m && names.some((n) => n && norm(m[1]) === norm(n)); });
  const aimedAt = (names) => pillars.filter((p) => list(p.fields.for).some((f) => names.some((n) => n && (norm(f).includes(norm(n)) || norm(n).includes(norm(f))))))
    .map((p, i) => ({ p, i, proven: provenFor(p, names) })).sort((a, b) => Number(b.proven) - Number(a.proven) || a.i - b.i).map((x) => x.p);
  const out = [];
  for (const [segName, pers] of want) {
    const seg = segName ? segs.find((x) => norm(x.title) === norm(segName) || norm(x.slug) === norm(segName)) : null;
    const lines = [];
    if (seg) {
      const why = (splitSections(seg.text, 2).sections.find((x) => norm(x.heading) === 'why they buy')?.text ?? seg.text).replace(/\s+/g, ' ').trim();
      lines.push(`## ${seg.title}`, clip(why, 600));
    }
    for (const name of pers) {
      const p = personas.find((x) => norm(x.title) === norm(name));
      if (!p) continue;
      const f = p.fields;
      lines.push(`### ${p.title}${seg ? ` in ${seg.title}` : ''}`,
        ...(f.problems?.length ? [`Their problems: ${list(f.problems).slice(0, 4).map((x) => clip(x, 160)).join(' / ')}`] : []),
        ...(f.how_they_buy ? [`How they buy: ${clip(f.how_they_buy, 240)}`] : []),
        ...(f.words?.length ? [`In their words: ${list(f.words).slice(0, 3).map((x) => `"${clip(x, 120)}"`).join(' ')}`] : []));
      const lead = aimedAt([p.title, seg?.title]);
      if (lead.length) lines.push(`Lead with: ${lead.slice(0, 3).map((x) => `${x.title}${x.fields.pain ? ` (${clip(x.fields.pain, 100)})` : ''}`).join('; ')}`);
    }
    if (seg && !pers.size) { const lead = aimedAt([seg.title]); if (lead.length) lines.push(`Lead with: ${lead.slice(0, 3).map((x) => x.title).join('; ')}`); }
    if (lines.length) out.push(lines.join('\n'));
  }
  if (!out.length) return null;
  const text = out.join('\n\n');
  return text.length > budget ? `${text.slice(0, budget - 1)}…` : text;
}

/** The ICP in the Brain, icp/core.md first. -> text | null */
export async function brainIcpText(supabase, ws) {
  const { data, error } = await supabase.from('workspace_context_files').select('path, body').eq('workspace_id', ws).like('path', 'brain/icp/%').limit(20);
  if (error) return null;
  const files = (data ?? []).filter((f) => stripFront(f.body) && parseFile(f.body ?? '').meta.status !== 'archived').sort((a, b) => (a.path === 'brain/icp/core.md' ? -1 : b.path === 'brain/icp/core.md' ? 1 : a.path.localeCompare(b.path)));
  return files.length ? files.map((f) => stripFront(f.body)).join('\n\n').slice(0, 6000) : null;
}
