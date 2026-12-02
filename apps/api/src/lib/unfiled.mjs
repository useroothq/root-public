// People and companies we only heard about (GET-1172): a name said on a call that matches no record
// is an unresolved mention. These are grouped one row per name, with a draft record from what was
// said, so someone can create the record and every mention of the name lands in its Memory.
//
// Pure: no database.

// The name check is core's (engineV2/names.mjs), shared with engine v2's filing.
import { isNameLike } from '@useroothq/core';
export { isNameLike };

const normName = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const TITLES = /\b(co-?founder|founder|ceo|cto|coo|cfo|cmo|cro|vp(?: of [a-z]+)?|head of [a-z]+|director(?: of [a-z]+)?|managing director|partner|investor|lawyer|accountant|advisor|consultant|engineer|designer|recruiter|owner)\b/i;
const AT_ROLE = /\b(?:founder|co-?founder|ceo|cto|coo|cfo|head|director|owner|partner|works?|working|employee|engineer|investor)\b[^.]{0,20}?\b(?:of|at|from|for)\s+/i;
const PROPER = /^((?:[A-Z][\w&.'-]*)(?:\s+[A-Z][\w&.'-]*){0,3})/;
/** "Founder of Northwind Labs" → "Northwind Labs": a role word, then the capitalised name after of/at. */
const companyIn = (text) => {
  const m = AT_ROLE.exec(text);
  return m ? (PROPER.exec(text.slice(m.index + m[0].length))?.[1] ?? null) : null;
};

/** The record a group's mentions suggest: name parts, and a title and company when a mention says them. Pure. */
export function draftFor({ kind, name, whys = [] }) {
  if (kind === 'company') {
    const domain = /^[a-z0-9-]+\.[a-z]{2,}$/i.test(name) ? name.toLowerCase() : null;
    return { name: domain ? domain.split('.')[0].replace(/^\w/, c => c.toUpperCase()) : name, domain };
  }
  const parts = String(name).trim().split(/\s+/);
  let title = null;
  let company = null;
  for (const w of whys) {
    const text = String(w ?? '');
    if (!title) title = text.match(TITLES)?.[1] ?? null;
    if (!company) company = companyIn(text);
  }
  const cap = (s) => (s ? s.replace(/\b\w/g, c => c.toUpperCase()) : s);
  return { first_name: parts[0] ?? '', last_name: parts.slice(1).join(' ') || '', title: title ? cap(title.toLowerCase()) : '', company: company ?? '', email: '' };
}

/**
 * Unresolved mentions → one group per name and kind, newest first: { key, kind, name, names,
 * mention_ids, count, sources, latest_at, whys, quotes, draft }. Jokes, hypotheticals, agenda lines,
 * dismissed ones and non-names are left out. Pure.
 */
export function groupUnfiled(rows, { dismissed = false } = {}) {
  const by = new Map();
  for (const r of rows ?? []) {
    if (r.tier !== 'unresolved' || r.resolved_entity_id) continue;
    if (['joke', 'hypothetical', 'agenda'].includes(r.standing)) continue;
    // Dismissed is archived: kept, and listed only when asked for.
    if ((r.method === 'not_linkable') !== dismissed) continue;
    if (!isNameLike(r.spoken_name)) continue;
    const key = `${r.mention_kind}|${normName(r.spoken_name)}`;
    if (!by.has(key)) by.set(key, { key, kind: r.mention_kind, name: r.spoken_name.trim(), names: new Set(), mention_ids: [], mentions: [], sources: new Set(), latest_at: null, whys: [], quotes: [] });
    const g = by.get(key);
    g.names.add(r.spoken_name.trim());
    g.mention_ids.push(r.id);
    // Each mention on its own, so one "Devin" can go to Devin Hale and another to someone else.
    g.mentions.push({ id: r.id, spoken: r.spoken_name.trim(), why: r.why ?? null, quote: r.quote ?? null, title: r.source_title ?? null, at: r.said_at ?? null });
    g.sources.add(`${r.source_kind}:${r.source_id}`);
    if (r.said_at && (!g.latest_at || r.said_at > g.latest_at)) g.latest_at = r.said_at;
    if (r.why && g.whys.length < 3 && !g.whys.includes(r.why)) g.whys.push(r.why);
    if (r.quote && g.quotes.length < 2) g.quotes.push({ text: r.quote, title: r.source_title ?? null });
  }
  return [...by.values()]
    .map(g => ({ ...g, mentions: g.mentions.sort((x, y) => String(y.at ?? '').localeCompare(String(x.at ?? ''))), names: [...g.names], count: g.mention_ids.length, sources: g.sources.size, draft: draftFor(g) }))
    .sort((a, b) => b.count - a.count || String(b.latest_at ?? '').localeCompare(String(a.latest_at ?? '')));
}

// ---- Who it might be: records with a name that sounds alike or shares its start ----

/** A rough sound key: first letter, then consonant classes, vowels and doubles dropped ("Coor" ~ "Kormakur"). */
export function soundKey(s) {
  const t = String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z]/g, '');
  if (!t) return '';
  const cls = { b: 1, f: 1, p: 1, v: 1, c: 2, g: 2, j: 2, k: 2, q: 2, s: 2, x: 2, z: 2, d: 3, t: 3, l: 4, m: 5, n: 5, r: 6 };
  const head = /[ck]/.test(t[0]) ? 'k' : t[0];
  let out = head;
  let last = cls[t[0]] ?? 0;
  for (const ch of t.slice(1)) {
    const c = cls[ch] ?? 0;
    if (c && c !== last) out += c;
    last = c;
  }
  return out;
}

function editDistance(a, b) {
  const m = a.length;
  const n = b.length;
  const d = Array.from({ length: m + 1 }, (_, i) => [i, ...Array(n).fill(0)]);
  for (let j = 1; j <= n; j++) d[0][j] = j;
  for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[m][n];
}

/**
 * The records a spoken name might be, best first, at most `max`: [{ id, kind, name, why }]. A record
 * whose full name, first name or alias equals it; one a letter or two away; one that sounds alike at
 * the start (a mis-heard name or a nickname: "Coor" for Kormakur). Suggestions only: a person links. Pure.
 */
export function candidatesFor(group, records, max = 3) {
  const { name, kind } = group;
  const n = normName(name);
  if (!n) return [];
  const first = n.split(' ')[0];
  const key = soundKey(first);
  const scored = [];
  for (const r of records) {
    if (r.kind !== kind) continue;
    const full = normName(r.name);
    const rFirst = full.split(' ')[0];
    const names = [full, rFirst, ...(r.aliases ?? []).map(normName)].filter(Boolean);
    let score = 0;
    let why = '';
    if (full === n || (r.aliases ?? []).map(normName).includes(n)) { score = 100; why = 'same name'; }
    else if (rFirst === n) { score = 90; why = 'same first name'; }
    else if (names.some(x => x.startsWith(`${n} `) || x === first)) { score = 80; why = 'same first name'; }
    else if (names.some(x => x.length > 3 && editDistance(x, n) <= (n.length > 6 ? 2 : 1))) { score = 60; why = 'spelled almost the same'; }
    // A sound-alike start, only when the first two letters agree too (c and k count as one): "Coor"
    // for Kormakur, never "Cole" for Pia or "Sagar" for Sigurdur.
    else if (key.length >= 2 && first.length >= 3 && soundKey(rFirst).startsWith(key)
      && first.slice(0, 2).replace(/c/g, 'k') === rFirst.slice(0, 2).replace(/c/g, 'k')) { score = 40; why = 'sounds like the start of the name'; }
    // Context: the account they work at is named in what was said ("Harborline's CRO" → the Devin at Harborline).
    if (score && r.company) {
      const co = normName(String(r.company).replace(/\.[a-z]{2,}$/i, ''));
      const said = ` ${normName([...(group.whys ?? []), ...(group.quotes ?? []).map(q => q.text)].join(' '))} `;
      if (co.length >= 3 && said.includes(` ${co} `)) { score += 25; why = `${why}; works at ${r.company}, named in what was said`; }
    }
    if (score) scored.push({ id: r.id, kind: r.kind, name: r.name, why, score, sub: r.company ?? null });
  }
  // A sound-alike is only offered when nothing closer is: it is the weakest hint.
  const strong = scored.some(c => c.score >= 60);
  return scored.filter(c => !strong || c.score >= 60)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name)).slice(0, max).map(({ score: _s, ...x }) => x);
}

/**
 * The accounts a group's reasons name ("RareCraft founder…", "Kormakur's prospect at Fernpointcap"):
 * known companies whose name appears in what was said about them. For a person: the account to put
 * them under. Pure.
 */
export function relatedCompanies(group, records, max = 2) {
  const text = ` ${normName([...(group.whys ?? []), ...(group.quotes ?? []).map(q => q.text)].join(' '))} `;
  const out = [];
  for (const r of records) {
    if (r.kind !== 'company') continue;
    const n = normName(r.name);
    if (n.length < 3 || n === normName(group.name)) continue;
    if (text.includes(` ${n} `)) out.push({ id: r.id, kind: 'company', name: r.name, domain: r.domain ?? null, why: 'named in what was said' });
    if (out.length >= max) break;
  }
  return out;
}

/**
 * Records ranked for what someone typed: a name or domain that starts with it first, then a word in
 * the name that starts with it, then anywhere (name, email, domain, alias). Nothing typed: as given.
 * "ivyent" finds ivyentrepreneurs.com. Pure.
 */
export function rankRecords(records, q, max = 12) {
  const t = String(q ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '');
  if (!t) return records.slice(0, max);
  const scored = [];
  for (const r of records) {
    const fields = [r.name, r.domain, r.email, ...(r.aliases ?? [])].filter(Boolean).map(v => String(v).toLowerCase());
    let score = 0;
    if (fields.some(f => f === t)) score = 100;
    else if (fields.some(f => f.startsWith(t))) score = 80;
    else if (fields.some(f => f.split(/[\s.@_-]+/).some(w => w.startsWith(t)))) score = 60;
    else if (fields.some(f => f.includes(t))) score = 40;
    if (score) scored.push({ r, score });
  }
  return scored.sort((a, b) => b.score - a.score || String(a.r.name).localeCompare(String(b.r.name))).slice(0, max).map(x => x.r);
}
