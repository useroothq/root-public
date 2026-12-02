// The network (GET-1174): people and accounts, and what connects them.
//
//   works at        a person's account (relationships works_at)
//   relationship    a typed link a person made: co-founder, advisor, employer… (relationships rel:<type>)
//   mentions        a fact on one record that names another (fact_entities), the fact as evidence
//
// Which records a fact names is found conservatively, the way Identity links: a full name, a first
// name only one person in the workspace has, an account's name or domain, a confirmed alias. A first
// name two people share ("Devin") names no one: a wrong link is worse than none.
//
// Pure, except where a function takes `db`.

export const RELATIONSHIP_TYPES = [
  'co-founder', 'colleague', 'employer', 'advisor', 'investor', 'introduced by', 'reports to', 'partner', 'client of', 'friend', 'family',
];
export const relType = (t) => `rel:${String(t).trim().toLowerCase().replace(/\s+/g, '_')}`;
export const relLabel = (type) => String(type).replace(/^rel:/, '').replace(/_/g, ' ');

const norm = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}. ]+/gu, ' ').replace(/\s+/g, ' ').trim();
/** Ordinary words a short name must never be (GET-1286): "and" is not Andy, "the" is not Theo. */
const SHORT_STOP = new Set(['and', 'the', 'for', 'can', 'man', 'may', 'mar', 'art', 'pat', 'sue', 'mark', 'rob', 'bob', 'ben', 'max', 'sam', 'tom', 'tim', 'dan', 'don', 'ken', 'kim', 'lee', 'les', 'joe',
  'abe', 'act', 'add', 'ada', 'all', 'als', 'and', 'any', 'are', 'ask', 'bea', 'bel', 'bet', 'big', 'but', 'cal', 'car', 'cha', 'chr', 'col', 'con', 'cor', 'das', 'dem', 'den', 'der', 'des', 'die', 'ein', 'eli', 'end', 'est',
  'eva', 'eve', 'fin', 'fra', 'gal', 'geo', 'gre', 'hal', 'han', 'har', 'hen', 'her', 'his', 'ian', 'ich', 'ion', 'jan', 'jen', 'jes', 'jim', 'jon', 'jos', 'jul', 'kar', 'kat', 'lar', 'lau', 'len', 'leo', 'lin', 'lis', 'lou',
  'luc', 'mac', 'mal', 'mat', 'mel', 'mic', 'mil', 'min', 'mon', 'nat', 'nic', 'nik', 'not', 'now', 'one', 'our', 'out', 'pau', 'pet', 'phi', 'ram', 'ray', 'red', 'ren', 'ric', 'ron', 'ros', 'sal', 'sar', 'sha', 'she', 'sim',
  'son', 'ste', 'tan', 'ter', 'tho', 'tra', 'use', 'val', 'van', 'via', 'vic', 'von', 'was', 'way', 'wil', 'win', 'you', 'zoe', 'also', 'anna', 'area', 'carl', 'chri', 'dani', 'dave', 'even', 'fran', 'from', 'have', 'here',
  'jack', 'jane', 'john', 'just', 'kate', 'last', 'like', 'mike', 'more', 'next', 'nick', 'only', 'over', 'paul', 'plan', 'sale', 'that', 'them', 'they', 'this', 'tool', 'well', 'were', 'what', 'when', 'will', 'with', 'work']);
const GENERIC_NAMES = new Set(['step', 'next', 'plan', 'data', 'team', 'the team', 'company', 'client', 'customer', 'partner', 'group', 'ai', 'labs', 'capital']);

/**
 * The names a fact can be matched on: [{ key, id }]. People by full name, and by first name when
 * exactly one person has it; accounts by name and domain; confirmed aliases. Pure.
 */
export function nameIndex(records) {
  const byKey = new Map();
  const add = (key, id) => {
    const k = norm(key);
    if (!k || k.length < 3 || GENERIC_NAMES.has(k)) return;
    byKey.set(k, byKey.has(k) && byKey.get(k) !== id ? null : id);   // two records, one name: no one
  };
  const firsts = new Map();
  for (const r of records) {
    if (r.kind === 'person') {
      if (r.first_name && r.last_name) add(`${r.first_name} ${r.last_name}`, r.id);
      if (r.first_name) firsts.set(norm(r.first_name), [...(firsts.get(norm(r.first_name)) ?? []), r.id]);
    } else {
      if (r.name) add(r.name, r.id);
      if (r.domain) { add(r.domain, r.id); add(String(r.domain).split('.')[0], r.id); }
    }
    for (const a of r.aliases ?? []) add(a, r.id);
  }
  for (const [first, ids] of firsts) if (ids.length === 1 && first.length >= 3 && !byKey.has(first)) byKey.set(first, ids[0]);
  // A short name (GET-1286): "Dom" for Soren, "Kor" for Kormakur. The first three or four letters of
  // a first name, when only one person's first name starts that way and it is not an ordinary word.
  const shorts = new Map();
  for (const first of firsts.keys()) {
    for (const n of [3, 4]) {
      if (first.length <= n + 1) continue;
      const k = first.slice(0, n);
      if (SHORT_STOP.has(k) || byKey.has(k)) continue;
      shorts.set(k, [...new Set([...(shorts.get(k) ?? []), first])]);
    }
  }
  for (const [k, list] of shorts) {
    const ids = list.flatMap(f => firsts.get(f) ?? []);
    if (list.length === 1 && ids.length === 1) byKey.set(k, ids[0]);
  }
  return [...byKey].filter(([, id]) => id).map(([key, id]) => ({ key, id })).sort((a, b) => b.key.length - a.key.length);
}

/** The records a text names, as [{ id, spoken }], never `selfId`. Longest names first, word-bounded. Pure. */
export function namesIn(text, index, selfId = null) {
  const t = ` ${norm(text)} `;
  const out = new Map();
  let rest = t;
  for (const { key, id } of index) {
    if (id === selfId || out.has(id)) continue;
    // "Pia's" reads "pia s" once normalized, so a possessive still names her.
    if (rest.indexOf(` ${key} `) < 0) continue;
    out.set(id, { id, spoken: key });
    rest = rest.replace(` ${key} `, ' · ');   // a longer name already matched is not matched again in part
  }
  return [...out.values()];
}

/**
 * The graph for a workspace, from rows already read: { nodes, edges }. Edges are undirected and
 * merged per pair and type; a mentions edge carries how many facts back it. Pure.
 */
export function buildNetwork({ records, relationships, links, talked = [], factCounts, hidden = new Set() }) {
  const byId = new Map(records.filter(r => !hidden.has(r.id)).map(r => [r.id, r]));
  const edges = new Map();
  const add = (a, b, type, claimId = null) => {
    if (!a || !b || a === b || !byId.has(a) || !byId.has(b)) return;
    const [x, y] = a < b ? [a, b] : [b, a];
    const key = `${x}|${y}|${type}`;
    const e = edges.get(key) ?? { a: x, b: y, type, label: type === 'works_at' ? 'works at' : type === 'mentions' ? 'mentioned' : type === 'talked_about' ? 'talked about' : relLabel(type), weight: 0, claims: [] };
    e.weight++;
    if (claimId && e.claims.length < 50) e.claims.push(claimId);
    edges.set(key, e);
  };
  for (const r of relationships) if (r.type === 'works_at' || String(r.type).startsWith('rel:')) add(r.from_entity_id, r.to_entity_id, r.type);
  for (const l of links) add(l.subject_id, l.entity_id, 'mentions', l.claim_id);
  // Talked about on a call with: someone on the call, and the person or account named on it (Memory).
  for (const t of talked ?? []) add(t.participant_id, t.entity_id, 'talked_about');
  const used = new Set([...edges.values()].flatMap(e => [e.a, e.b]));
  const nodes = [...used].map(id => {
    const r = byId.get(id);
    return { id, kind: r.kind, name: r.name, domain: r.domain ?? null, company_id: r.company_id ?? null, facts: factCounts.get(id) ?? 0, teammate: !!r.teammate };
  });
  return { nodes, edges: [...edges.values()] };
}

/** The part of the network within `depth` hops of `center`. Pure. */
export function around({ nodes, edges }, center, depth = 2) {
  if (!center) return { nodes, edges };
  const near = new Set([center]);
  let frontier = [center];
  for (let d = 0; d < depth; d++) {
    const next = [];
    for (const e of edges) {
      for (const [x, y] of [[e.a, e.b], [e.b, e.a]]) if (frontier.includes(x) && !near.has(y)) { near.add(y); next.push(y); }
    }
    frontier = next;
  }
  return { nodes: nodes.filter(n => near.has(n.id)), edges: edges.filter(e => near.has(e.a) && near.has(e.b)) };
}

// ---- Suggested relationships: what a fact says two records are to each other ----

// The first cue a sentence holds, in this order (a co-founder is not also "a partner").
const CUES = [
  ['co-founder', /\bco-?founders?\b|\bfounded\b.*\btogether\b/],
  ['family', /\b(girlfriend|boyfriend|wife|husband|partner's|brother|sister|father|mother|son|daughter|cousin|uncle|aunt|family)\b/],
  ['friend', /\bfriends?\b|\bfriendship\b/],
  ['advisor', /\badvis(or|ors|ory|er|es|ed|ing)\b|\bmentor(s|ed|ing)?\b/],
  ['investor', /\binvest(or|ors|ed|s|ing)\b|\bbacked by\b/],
  ['introduced by', /\bintroduc(ed|es|e|tion|ing)\b|\breferr(ed|al)\b/],
  ['reports to', /\breports? to\b|\b(boss|manager)\b/],
  ['employer', /\bwork(s|ed|ing)? (at|for)\b|\bemploy(s|ed|er|ee)\b|\bformer employer\b|\bjoined\b/],
  ['client of', /\b(client|customer)s? of\b|\bbuys? from\b/],
  ['colleague', /\bcolleagues?\b|\bteammates?\b|\bwork(s|ed)? with\b/],
  ['partner', /\bpartner(s|ed|ing|ship|ships)?\b/],
];
const PEOPLE_ONLY = new Set(['family', 'friend', 'co-founder', 'reports to', 'colleague']);

/** The relationship a sentence names, or null. Pure. */
export function relationshipCue(text) {
  const t = String(text ?? '').toLowerCase();
  for (const [type, re] of CUES) if (re.test(t)) return type;
  return null;
}

const NEAR = 5;   // words between the cue and the name, at most
const escRe = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The relationship a fact says its record has to another, or null: a cue in the same clause as one
 * of the other's names, at most NEAR words away, as { type, named } where `named` is true when the
 * name comes before the cue ("Cara 5% advisory shares": the cue is about Cara). Only the fact's own words count, not its context:
 * "his girlfriend lives there" in a fact that names Pia later says nothing about Pia. Pure.
 */
export function cueNear(content, names) {
  for (const clause of String(content ?? '').toLowerCase().split(/[;.!?()]|\s[–—-]\s/)) {
    const words = clause.split(/\s+/).filter(Boolean);
    // Where each name starts, as a word index ("pia's" still starts with pia).
    const nameAt = [];
    for (const n of names.filter(x => x && x.length >= 3).map(x => x.toLowerCase())) {
      const re = new RegExp(`^${escRe(n)}(?![\\p{L}\\p{N}])`, 'u');
      for (let i = 0; i < words.length; i++) if (re.test(words.slice(i).join(' '))) nameAt.push(i);
    }
    if (!nameAt.length) continue;
    for (const [type, re] of CUES) {
      const g = new RegExp(re.source, 'g');
      let m;
      while ((m = g.exec(clause))) {
        const cueWord = clause.slice(0, m.index).split(/\s+/).filter(Boolean).length;
        const near = nameAt.filter(i => Math.abs(i - cueWord) <= NEAR);
        if (near.length) return { type, named: near.some(i => i < cueWord) };
        if (!m[0]) g.lastIndex++;
      }
    }
  }
  return null;
}

/**
 * Relationships the facts suggest, for someone to confirm: a fact on one record that names another
 * (fact_entities) in words that say what they are to each other. One per pair and type, its facts as
 * evidence, newest first; never a pair that already has that type, open or turned down, in either
 * direction. `records` is the network's (without the workspace's own members). Pure.
 */
export function suggestRelationships({ facts, links, records, existing = [] }) {
  const byId = new Map(records.map(r => [r.id, r]));
  const factById = new Map(facts.map(f => [f.id, f]));
  const had = new Set(existing.map(r => [r.from_entity_id, r.to_entity_id].sort().join('|') + '|' + r.type));
  const out = new Map();
  for (const l of links) {
    const f = factById.get(l.claim_id);
    if (!f || f.entity_id === l.entity_id) continue;
    const a = byId.get(f.entity_id);
    const b = byId.get(l.entity_id);
    if (!a || !b) continue;
    // The names the other was called by: what was said (fact_entities.spoken), full name, first name.
    const names = [l.spoken, b.name, b.kind === 'person' ? String(b.name ?? '').split(/\s+/)[0] : String(b.name ?? '').split('.')[0]].filter(Boolean);
    const cue = cueNear(f.content, [...new Set(names)]);
    if (!cue) continue;
    const type = cue.type;
    if (PEOPLE_ONLY.has(type) && (a.kind !== 'person' || b.kind !== 'person')) continue;
    if (type === 'employer' && a.kind === b.kind) continue;
    // "Rarecraft is Pia's employer": the account comes first. Otherwise the one the cue is about:
    // "Pia advises Rhea" on Pia's record is Pia; "giving Pia advisory shares" is Pia.
    const [from, to] = type === 'employer' ? (a.kind === 'person' ? [b, a] : [a, b]) : cue.named ? [b, a] : [a, b];
    const rel = relType(type);
    if (had.has([from.id, to.id].sort().join('|') + '|' + rel)) continue;
    const key = `${[from.id, to.id].sort().join('|')}|${type}`;
    const s = out.get(key) ?? { from: from.id, to: to.id, type, label: type, evidence: [] };
    if (!s.evidence.some(e => e.id === f.id)) s.evidence.push({ id: f.id, on: f.entity_id, content: f.content, quote: f.quote ?? null, title: f.title ?? null, at: f.at ?? null });
    out.set(key, s);
  }
  return [...out.values()]
    .map(s => ({ ...s, evidence: s.evidence.sort((x, y) => String(y.at ?? '').localeCompare(String(x.at ?? ''))) }))
    .sort((x, y) => y.evidence.length - x.evidence.length);
}
