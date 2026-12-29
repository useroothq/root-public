// The reader names each fact's theme while it reads (GET-1845). Pure parts shared by the Sort pass
// (run.mjs, prompts.mjs), the filing (themes/themes.mjs) and the catalog backfill (themes/catalog.mjs).
//
// Theme assignment is concept resolution, the way identity resolution works on people: the reader
// gets the workspace's theme catalog, like it gets the known people, and either points at one ("t3")
// or, only when clearly none fits, names a new one ("new:Slow onboarding"). Embeddings are not needed
// for a theme to form; when they exist they only propose merges between themes that drifted apart.
//
// A theme is a CONCEPT, not a category: "Slow onboarding" gathers a pain about it, an objection about
// it and an ask to speed it up. The fact keeps its category on its link (claim_themes.category), so a
// theme still counts "as a pain" or "as an objection". A competitor theme is its own kind: one per
// competitor, resolved by name (market_entities).
//
// The list the reader sees is the catalog: concepts most used first, each with its one-line definition
// (what belongs and what does not), at most THEME_LIST_CAP; then the competitors, at most
// COMPETITOR_LIST_CAP. Definitions, not only names: a name alone lets two runs read a fact two ways.

/** The claim categories a fact can carry to get a theme (themes.mjs THEME_CATEGORIES). */
export const READER_THEME_CATEGORIES = ['pain', 'objection', 'goal', 'requirement', 'blocker', 'risk_signal', 'expansion_signal', 'competitor'];
/** fact_themes.category of a concept theme; a competitor theme is 'competitor'. */
export const CONCEPT = 'concept';
export const isConcept = (t) => t && t.category !== 'competitor';

/**
 * How many concepts the reader sees. A workspace should settle at about 25 to 60; 120 leaves room for
 * a messy start. A line is a short name and a definition of up to 140 characters, about 35 tokens, so a
 * full list is about 4,200 tokens on every live Sort call (the competitors add about 10 tokens each).
 * ROOT_THEME_LIST_CAP overrides.
 */
export const THEME_LIST_CAP = 120;
export const COMPETITOR_LIST_CAP = 40;
export const themeListCap = () => { const v = Number(process.env.ROOT_THEME_LIST_CAP); return Number.isInteger(v) && v > 0 && v <= 300 ? v : THEME_LIST_CAP; };

const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n).trim();

// Words that carry no meaning in a theme name: "The setup is slow" and "setup slow" are one theme.
const STOP = new Set(['a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'it', 'its', 'of', 'to', 'for', 'in', 'on', 'at', 'by',
  'with', 'and', 'or', 'our', 'their', 'your', 'my', 'we', 'they', 'you', 'too', 'very', 'so', 'that', 'this', 'than', 'as', 'from', 'about',
  'into', 'there', 'just', 'really', 'quite', 'bit', 'some', 'any']);

/** A word in its singular form, by the plain English endings only ("deals" deal, "policies" policy). Pure. */
export function singular(w) {
  if (w.length <= 3) return w;
  if (/ies$/.test(w)) return `${w.slice(0, -3)}y`;
  if (/(ss|us|is)$/.test(w)) return w;
  if (/(ches|shes|xes|sses)$/.test(w)) return w.slice(0, -2);
  if (/s$/.test(w)) return w.slice(0, -1);
  return w;
}

/**
 * A theme name as it compares: lower case, no punctuation, no stopwords, plural endings folded, words
 * in order. "Setup takes longer than promised." and "setup take longer promised" are one key. Pure.
 */
export function themeNameKey(name) {
  return String(name ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\p{L}\p{N} ]+/gu, ' ')
    .split(/\s+/).filter(w => w && !STOP.has(w)).map(singular).join(' ');
}

/** A reader's new theme name, cleaned: one line, sentence case, at most 60 characters. Null when empty. Pure. */
export function cleanThemeName(name) {
  const s = clean(String(name ?? '').replace(/^new:\s*/i, '').replace(/^["']|["']$/g, ''), 60).replace(/[.!?;:,]+$/, '');
  if (!s || !themeNameKey(s)) return null;
  return s[0].toUpperCase() + s.slice(1);
}

const mostUsed = (a, b) => (b.fact_count ?? 0) - (a.fact_count ?? 0) || String(a.name).localeCompare(String(b.name)) || String(a.id ?? '').localeCompare(String(b.id ?? ''));

/**
 * The catalog as the reader sees it: live concepts most used first (at most `cap`), then live
 * competitors most used first (at most `competitorCap`). An entry with no id is a catalog entry not
 * filed yet (the backfill's catalog); it is created the first time a fact is assigned to it. Pure.
 */
export function catalogList(themes, { cap = themeListCap(), competitorCap = COMPETITOR_LIST_CAP } = {}) {
  const live = (themes ?? []).filter(t => t?.name && !t.merged_into);
  const seen = new Set();
  const concepts = [];
  for (const t of live.filter(isConcept).sort(mostUsed)) {
    const k = themeNameKey(t.name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    concepts.push(t);
  }
  return [...concepts.slice(0, cap), ...live.filter(t => !isConcept(t) && t.id).sort(mostUsed).slice(0, competitorCap)];
}

/**
 * The theme list the reader sees, with short refs (t1, t2, ...) in place of ids: cheaper than uuids
 * and impossible to half-copy. `themes` [{ id?, category, name, description?, fact_count? }]: concepts
 * with their definition, then competitors marked [competitor] (catalogList). Returns
 * { text, refOf: Map ref → theme }. Pure.
 */
export function renderThemeList(themes, opts = {}) {
  const list = catalogList(themes, opts);
  const refOf = new Map();
  const lines = list.map((t, n) => {
    const ref = `t${n + 1}`;
    refOf.set(ref, t);
    if (!isConcept(t)) return `${ref} [competitor] ${clean(t.name, 60)}`;
    const desc = clean(t.description, 140);
    return `${ref} ${clean(t.name, 60)}${desc && desc.toLowerCase() !== String(t.name).toLowerCase() ? `: ${desc}` : ''}`;
  });
  return { text: lines.join('\n'), refOf };
}

/**
 * What a theme is, and how to assign one, said once for the Sort pass, the backfill and the merge
 * step. Invented examples only.
 */
export const THEME_GRANULARITY = `A theme is the broad, recurring issue a manager would count across customers, whatever kind of
fact says it: "Slow onboarding" gathers a pain about it, an objection about it and an ask to speed it
up. A whole workspace has about 25 to 60 themes, never one per fact.
- Prefer a listed theme whenever the fact is a case of it: read its definition, not only its name.
  "The second team's rollout stalled" and "the first week was a slog" are both "Slow onboarding".
- Only when clearly no listed theme fits, write "new:<name>": 2 to 5 plain words naming the problem, not
  the detail, in sentence case ("new:Slow onboarding", "new:Hard to prove ROI", "new:Low user adoption";
  never "new:Second product onboarding stalls" or "new:Onboarding feedback").
- One problem, one name: "Cannot prove it worked" and "Hard to prove the tool worked" are one theme.
- Shared words are not a shared theme: "setup is slow" and "the setup call was moved" are two.`;

/**
 * The reader's theme for one fact, checked: an existing theme by its ref ({ id, name, category }, plus
 * `definition` for a catalog entry not filed yet), a new name ({ name }), or null (left out, or a ref
 * that is not on the list). Pure.
 */
export function parseThemeChoice(raw, refOf = new Map()) {
  if (raw == null) return null;
  const s = String(typeof raw === 'object' ? raw.id ?? raw.ref ?? raw.name ?? '' : raw).trim();
  if (!s || /^(null|none|n\/a|-)$/i.test(s)) return null;
  const ref = /^t\d+$/i.test(s) ? s.toLowerCase() : null;
  if (ref) {
    const t = refOf.get(ref);
    if (!t) return null;
    return { ...(t.id ? { id: t.id } : { definition: t.description ?? null }), name: t.name, category: t.category ?? CONCEPT };
  }
  // A bare name without "new:" is read as a new name too: an older or smaller model may drop the prefix.
  const name = cleanThemeName(s);
  return name ? { name } : null;
}

/** The key two runs' choices compare by: the theme's id, else its folded name. Pure. */
export const choiceKey = (c) => (c?.id ? `id:${c.id}` : c?.name ? `name:${themeNameKey(c.name)}` : null);
