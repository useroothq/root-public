// The theme catalog for facts already on file (GET-1845): catalog first, then assign.
//
// A theme is a concept across categories (themes.mjs). Naming themes one fact at a time makes a run
// depend on the order facts arrive in: the first batch's names steer every later batch. So the
// backfill works in two stages, the way a person would.
//
//   carry over  themes already on file (per-category themes from before concepts, and the embedding
//               path's) are concepts now: names that mean the same merge (tidy), then the model merges
//               the ones that are the same problem (consolidation). Old ids keep merged_into, and their
//               links move over keeping each link's category. A dry run lists the merges.
//   stage A     the catalog. A sample of up to CATALOG_SAMPLE facts, spread across accounts and
//               categories, goes to the model in chunks of CATALOG_CHUNK; each chunk proposes themes
//               (2 to 5 word name, a definition saying what belongs and what does not). The existing
//               concepts seed the catalog and are never merged away by it. The chunks' proposals are
//               merged into one catalog by the consolidation prompt.
//   stage B     assignment. Facts in a fixed order (account, then said date, then id), in batches of
//               ASSIGN_BATCH of any category, are classified against the catalog. A new theme only
//               when clearly none fits; it joins the catalog for the next batches.
//   then        names that mean the same merge, and one consolidation pass over all concepts.
//
// The model answers at temperature 0 where the door allows (the caller's `ask`). stabilityCheck runs
// stage B twice over the same sample and catalog and says how often a fact got the same theme.
// rebuildPlan / applyRebuild clear what the reader and the embedding path made, never a human's link
// or a competitor theme, so the stages can run from a clean slate (--rebuild).

import {
  themer, themeKind, loadClaims, liveFact, saidAt, accountsOf, olderFirst, clean, isVagueName, THEME_CATEGORIES,
} from './themes.mjs';
import { ABOUT_US_COMPLAINT_KINDS } from '../services/complaints.mjs';
import { CONCEPT, THEME_GRANULARITY, catalogList, renderThemeList, parseThemeChoice, choiceKey, themeNameKey, cleanThemeName, themeListCap } from '../engineV2/themeList.mjs';

const must = ({ data, error }) => { if (error) throw error; return data ?? []; };
const CHUNK = 200;

export const CATALOG_SAMPLE = 300;
export const CATALOG_CHUNK = 100;
export const ASSIGN_BATCH = 40;
/** At most this many concepts go to the model in one consolidation call, most used first (about 35 tokens a line). */
export const CONSOLIDATE_MAX = 300;

const parseJson = (text) => {
  const s = String(text ?? '');
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(s.slice(start, end + 1)); } catch { return null; }
};
const mostUsed = (a, b) => (b.fact_count ?? 0) - (a.fact_count ?? 0) || olderFirst(a, b);

// ---- Facts ----

/**
 * Every live fact of a themed category, in a fixed order: account, then said date, then id. Each
 * { id, entity_id, account, cat, text, entity, said, claim }.
 */
export async function loadFacts(db, ws) {
  const ids = [];
  for (let from = 0; from < 400000; from += 1000) {
    const rows = must(await db.from('claims').select('id').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
      .in('value->>category', THEME_CATEGORIES).order('id').range(from, from + 999));
    ids.push(...rows.map(r => r.id));
    if (rows.length < 1000) break;
  }
  const claims = [];
  for (let i = 0; i < ids.length; i += CHUNK) claims.push(...(await loadClaims(db, ws, ids.slice(i, i + CHUNK))).filter(liveFact));
  return asFacts(db, ws, claims);
}

/** Live claims as facts to theme, in the fixed order, only the themed categories. */
async function asFacts(db, ws, claims) {
  const accounts = await accountsOf(db, ws, claims.map(c => c.entity_id));
  return orderFacts(claims.map(c => ({ id: c.id, entity_id: c.entity_id, account: accounts.get(c.entity_id) ?? c.entity_id,
    cat: String(c.value?.category ?? '').toLowerCase(), text: String(c.value?.content ?? ''), entity: c.value?.metadata?.entity ?? null,
    said: saidAt(c), claim: c })).filter(f => THEME_CATEGORIES.includes(f.cat)));
}

/** Facts in the fixed order: account, said date, id. Pure. */
export function orderFacts(facts) {
  return [...facts].sort((a, b) => String(a.account ?? '').localeCompare(String(b.account ?? '')) || String(a.said ?? '').localeCompare(String(b.said ?? ''))
    || String(a.id).localeCompare(String(b.id)));
}

/**
 * Up to `n` facts spread across accounts and categories: one from each (account, category) in turn,
 * round after round, in a fixed order. Pure.
 */
export function sampleFacts(facts, n = CATALOG_SAMPLE) {
  const buckets = new Map();
  for (const f of orderFacts(facts)) {
    const k = `${f.cat}|${f.account}`;
    buckets.set(k, [...(buckets.get(k) ?? []), f]);
  }
  const keys = [...buckets.keys()].sort();
  const out = [];
  for (let round = 0; out.length < n; round++) {
    let any = false;
    for (const k of keys) {
      const f = buckets.get(k)[round];
      if (!f) continue;
      any = true;
      out.push(f);
      if (out.length >= n) break;
    }
    if (!any) break;
  }
  return orderFacts(out);
}

const factLine = (f, n) => `${n}. [${f.cat}] ${clean(f.text, 300)}${f.entity ? ` (named: ${clean(f.entity, 60)})` : ''}`;

// ---- Stage A: the catalog ----

/** The prompt that proposes a catalog from a sample of facts. `seeds` the concepts already on file. Pure. */
export function buildCatalogPrompt({ facts, seeds = [] }) {
  const seedLines = seeds.map(s => `- ${clean(s.name, 60)}${s.description ? `: ${clean(s.description, 160)}` : ''}`).join('\n');
  return `Below is a sample of facts from one company's customer conversations, each with the kind of fact it is.
Propose the company's theme catalog: the broad, recurring problems and asks a manager would count across
customers.

${THEME_GRANULARITY}
- A whole workspace has about 25 to 60 themes. This is a sample, so propose only themes these facts show.
- The kind of fact does not make a theme: a pain, an objection and a requirement about the same problem
  are one theme. Competitors are not themes here; leave them out.
- Each theme: a name of 2 to 5 plain words and a one-line definition saying what belongs and what does
  not ("Slow onboarding: time from signed to live drags; not handoff gaps, which are their own theme").
- The themes already in the catalog stay as they are. Propose only what they do not cover.

ALREADY IN THE CATALOG
${seedLines || '(none yet)'}

FACTS
${facts.map((f, i) => factLine(f, i + 1)).join('\n')}

Reply with JSON only: {"themes":[{"name":"...","definition":"..."}]}`;
}

/** The proposed themes: [{ name, definition }], names cleaned, one per name key. Pure. */
export function parseCatalog(text) {
  const o = parseJson(text);
  const seen = new Set();
  const out = [];
  for (const r of Array.isArray(o?.themes) ? o.themes : []) {
    const name = cleanThemeName(r?.name);
    const k = name && themeNameKey(name);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push({ name, definition: clean(r?.definition, 200) || null });
  }
  return out;
}

/**
 * Stage A: the catalog for `sample`, seeded by the concepts on file. Each chunk's proposals are kept
 * unless a seed has the same name; when more than one chunk proposed themes, they are merged by the
 * consolidation prompt (a group with a seed drops its proposals; otherwise the group's keep survives).
 * Returns [{ id?, name, description, category: 'concept', fact_count, seed }], seeds first.
 */
export async function buildCatalog(ask, sample, seeds = [], { chunk = CATALOG_CHUNK, log = () => {} } = {}) {
  const catalog = seeds.map(s => ({ id: s.id, name: s.name, description: s.description ?? null, category: CONCEPT, fact_count: s.fact_count ?? 0, seed: true }));
  const keys = new Map(catalog.map(c => [themeNameKey(c.name), c]));
  const proposed = new Map();   // name key → { name, description, fact_count: times proposed }
  let chunks = 0;
  for (let i = 0; i < sample.length; i += chunk) {
    const part = sample.slice(i, i + chunk);
    const answer = await ask(buildCatalogPrompt({ facts: part, seeds: catalog }), 'themes_catalog');
    const got = parseCatalog(answer);
    chunks++;
    log(`catalog chunk ${chunks}: ${got.length} theme(s) proposed`);
    for (const g of got) {
      const k = themeNameKey(g.name);
      if (keys.has(k)) continue;
      const have = proposed.get(k);
      if (have) have.fact_count++;
      else proposed.set(k, { name: g.name, description: g.definition, category: CONCEPT, fact_count: 1, seed: false });
    }
  }
  let fresh = [...proposed.values()];
  if (chunks > 1 && fresh.length > 1) {
    const list = [...catalog, ...fresh];
    const answer = await ask(buildConsolidatePrompt({ themes: list }), 'themes_consolidate');
    const drop = new Set();
    for (const g of parseConsolidation(answer, list.length)) {
      const members = g.members.map(n => list[n - 1]);
      if (members.some(m => m.seed)) { for (const m of members) if (!m.seed) drop.add(m); continue; }
      const into = survivor(members, g.keep ? list[g.keep - 1] : null);
      for (const m of members) if (m !== into) drop.add(m);
    }
    fresh = fresh.filter(f => !drop.has(f));
  }
  return [...catalog, ...fresh];
}

// ---- Stage B: assignment ----

/** The prompt that classifies a batch of facts, of any category, against the catalog. Pure. */
export function buildAssignPrompt({ catalog, facts }) {
  return `Below are facts from customer conversations, each with the kind of fact it is. Give each fact its theme
from the catalog.

${THEME_GRANULARITY}
- The kind of fact does not pick the theme: a pain and an objection about the same problem get the
  same theme.
- Pick the ref of the catalog theme whose definition the fact fits. Facts in this batch that are the
  same new problem get the same new name.
- A competitor fact's theme is the competitor itself: its [competitor] ref, else "new:<its name>"; null
  when the fact does not name one. A [competitor] ref is only for a competitor fact.
- null when the fact is too vague to count.

CATALOG
${String(catalog ?? '').trim() || '(none yet)'}

FACTS
${facts.map((f, i) => factLine(f, i + 1)).join('\n')}

Reply with JSON only: {"themes":[{"n":1,"theme":"t3"},{"n":2,"theme":"new:..."},{"n":3,"theme":null}]}`;
}

/** The answers by fact number: n → the raw theme ("t3", "new:...", or null). Pure. */
export function parseThemeAssignments(text) {
  const o = parseJson(text);
  const out = new Map();
  for (const r of Array.isArray(o?.themes) ? o.themes : []) {
    const n = Number(r?.n);
    if (Number.isInteger(n) && n > 0 && r?.theme != null) out.set(n, r.theme);
  }
  return out;
}

/**
 * Classify `facts` against a catalog in batches, without filing anything. `catalogOf()` gives the
 * catalog entries for the next batch; `onBatch(part, choices)` sees each batch's choices (Map fact id →
 * choice). Returns { choices, failed }.
 */
export async function assignFacts(ask, facts, catalogOf, { batch = ASSIGN_BATCH, cap = themeListCap(), onBatch = null, log = () => {} } = {}) {
  const choices = new Map();
  let failed = 0;
  const total = Math.ceil(facts.length / batch);
  for (let i = 0, b = 1; i < facts.length; i += batch, b++) {
    const part = facts.slice(i, i + batch);
    const list = renderThemeList(await catalogOf(), { cap });
    const answer = parseThemeAssignments(await ask(buildAssignPrompt({ catalog: list.text, facts: part }), 'themes_assign'));
    if (!answer.size) { failed++; log(`batch ${b}/${total}: no answer`); continue; }
    const mine = new Map();
    part.forEach((f, n) => {
      const ch = parseThemeChoice(answer.get(n + 1), list.refOf);
      // A competitor ref for a fact that is not a competitor (or the other way round) is not used.
      if (ch && (!ch.category || themeKind(ch.category) === themeKind(f.cat))) mine.set(f.id, ch);
    });
    for (const [k, v] of mine) choices.set(k, v);
    if (onBatch) await onBatch(part, mine);
    log(`batch ${b}/${total}: ${mine.size}/${part.length} themed`);
  }
  return { choices, failed };
}

/**
 * Theme these facts the way the reader themes a call (GET-1859): the model files each one against the
 * workspace's live themes, and names a new one only when none fits. For facts filed without the
 * reader's theme, such as an email thread's: they have no embedding, so the nearest-theme path skips
 * them, and a fact in no theme is never counted on the complaints board. Facts already in a theme of
 * their category are skipped. Never throws. Returns { counts, failed } or null when there was nothing to theme.
 */
export async function themeFactsByReader(db, ws, ask, claimIds, { batch = ASSIGN_BATCH, cap = themeListCap(), log = () => {}, themerOf = null } = {}) {
  try {
    const ids = [...new Set(claimIds ?? [])].filter(Boolean);
    if (!ids.length) return null;
    const claims = [];
    for (let i = 0; i < ids.length; i += CHUNK) claims.push(...(await loadClaims(db, ws, ids.slice(i, i + CHUNK))).filter(liveFact));
    const done = new Set();
    for (let i = 0; i < ids.length; i += CHUNK) {
      for (const r of must(await db.from('claim_themes').select('claim_id, category').eq('workspace_id', ws).in('claim_id', ids.slice(i, i + CHUNK)))) done.add(`${r.claim_id}|${r.category}`);
    }
    const facts = (await asFacts(db, ws, claims)).filter(f => !done.has(`${f.id}|${f.cat}`));
    if (!facts.length) return null;
    const t = themerOf ?? themer(db, ws);
    const catalogOf = async () => [...(await t.themesOf(CONCEPT)), ...(await t.themesOf('competitor'))].filter(x => !x.merged_into);
    const r = await assignFacts(ask, facts, catalogOf, { batch, cap, log, onBatch: async (_part, mine) => {
      if (mine.size) await t.add([...mine.keys()], { choices: mine, onlyChosen: true });
    } });
    return { counts: t.counts, failed: r.failed };
  } catch (e) {
    console.warn('[THEMES] reader themes not filed:', e?.message ?? e);
    return null;
  }
}

/** Every live concept up to this many goes on the list: a complaint about our product is often a small theme, cut from a shorter list. */
export const ABOUT_US_THEME_CAP = 400;

/**
 * Give a customer's complaints about our product (about_us_claims: a bug, friction, slow setup) the
 * live theme their words fit (GET-1859), so the complaints board counts them beside the facts filed
 * in that theme. The same assignment as a fact's, against the live concepts; a row whose problem no
 * theme on file fits is left without one (it never starts a theme of its own). `sourceRef` limits it
 * to one conversation; without it, every complaint row not themed yet. Never throws. Returns
 * { themed, rows, failed } or null when there was nothing to theme.
 */
export async function themeAboutUsByReader(db, ws, ask, { sourceRef = null, batch = ASSIGN_BATCH, cap = ABOUT_US_THEME_CAP, log = () => {}, themerOf = null } = {}) {
  try {
    let q = db.from('about_us_claims').select('id, kind, content, company_id, contact_id, occurred_at').eq('workspace_id', ws)
      .eq('home', 'our_product').in('kind', [...ABOUT_US_COMPLAINT_KINDS]).is('retired_at', null).is('theme_id', null);
    if (sourceRef) q = q.eq('source_ref', sourceRef);
    const rows = must(await q.limit(2000));
    if (!rows.length) return null;
    const facts = orderFacts(rows.map(r => ({ id: r.id, entity_id: r.contact_id ?? r.company_id, account: r.company_id ?? r.contact_id,
      // Said about our product, not about their own work: the theme is the problem with what we sell.
      cat: r.kind, text: `About our product: ${String(r.content ?? '')}`, entity: null, said: r.occurred_at })));
    const t = themerOf ?? themer(db, ws, { dry: true });
    const live = async () => (await t.themesOf(CONCEPT)).filter(x => !x.merged_into && x.id);
    const byName = async () => new Map((await live()).map(x => [themeNameKey(x.name), x.id]));
    let themed = 0;
    const r = await assignFacts(ask, facts, live, { batch, cap, log, onBatch: async (_part, mine) => {
      const names = await byName();
      for (const [id, ch] of mine) {
        const themeId = ch.id ?? names.get(themeNameKey(ch.name)) ?? null;
        if (!themeId) continue;
        must(await db.from('about_us_claims').update({ theme_id: themeId }).eq('workspace_id', ws).eq('id', id));
        themed++;
      }
    } });
    return { themed, rows: rows.length, failed: r.failed };
  } catch (e) {
    console.warn('[THEMES] about-us themes not filed:', e?.message ?? e);
    return null;
  }
}

// ---- Consolidation ----

/** The prompt that finds concepts that are the same problem. Pure. `themes` [{ name, description, fact_count }]. */
export function buildConsolidatePrompt({ themes }) {
  const lines = themes.map((t, n) => `${n + 1}. ${clean(t.name, 60)} (${t.fact_count ?? 0} fact${(t.fact_count ?? 0) === 1 ? '' : 's'})${t.description ? `: ${clean(t.description, 160)}` : ''}`).join('\n');
  return `Below are the themes in one company's customer conversations, each with how many facts it holds and one
line of what belongs in it. Many were named one fact at a time, or once per kind of fact, so several
often mean the same problem.

${THEME_GRANULARITY}

Group the themes that are the same problem, so each group becomes one theme a manager would count.
- Group only real duplicates and close variants of one problem: "Slow onboarding" and "Slow setup";
  "Unreliable CRM sync", "Fragile integrations" and "Integrations break unnoticed".
- A narrower cause or case of a broad theme is NOT the same theme: leave "CSV import errors" apart from
  "Slow setup", and never fold a broad theme into a narrow one.
- In each group, "keep" is the theme whose name should survive: the broadest name, usually the most used.
- Every theme appears in at most one group.

THEMES
${lines}

Reply with JSON only: {"groups":[{"keep":1,"same":[4,7]},{"keep":2,"same":[9]}]}  ([] when nothing is the same).`;
}

/**
 * The groups from the reply: [{ keep, members }], members the distinct 1-based numbers within 1..count
 * (keep among them), two or more each, no number twice. Also reads a bare array of numbers. Pure.
 */
export function parseConsolidation(text, count) {
  const o = parseJson(text);
  const used = new Set();
  const out = [];
  const ok = (n) => Number.isInteger(n) && n >= 1 && n <= count && !used.has(n);
  for (const g of Array.isArray(o?.groups) ? o.groups : []) {
    const keep = Number(Array.isArray(g) ? NaN : g?.keep);
    const raw = Array.isArray(g) ? g : [g?.keep, ...(Array.isArray(g?.same) ? g.same : [])];
    const members = [...new Set(raw.map(Number).filter(ok))];
    if (members.length < 2) continue;
    for (const n of members) used.add(n);
    out.push({ keep: members.includes(keep) ? keep : null, members });
  }
  return out;
}

/**
 * The theme a group merges into: the model's keep, unless another member holds more facts (a broad
 * theme is never absorbed into a narrower, less used one); else the most used, then the oldest. Pure.
 */
export function survivor(members, keep = null) {
  const top = [...members].sort(mostUsed)[0];
  if (keep && members.includes(keep) && (keep.fact_count ?? 0) >= (top.fact_count ?? 0)) return keep;
  return top;
}

/** One consolidation pass over a themer's live concepts. Returns { merges, failed }. */
export async function consolidateConcepts(t, ask, { log = () => {} } = {}) {
  const list = (await t.themesOf(CONCEPT)).filter(x => !x.merged_into && !x.market_entity_id).sort(mostUsed).slice(0, CONSOLIDATE_MAX);
  if (list.length < 2) return { merges: [], failed: 0 };
  const answer = await ask(buildConsolidatePrompt({ themes: list }), 'themes_consolidate');
  if (answer == null) { log('consolidate: no answer'); return { merges: [], failed: 1 }; }
  const merges = [];
  for (const g of parseConsolidation(answer, list.length)) {
    const members = g.members.map(n => list[n - 1]).filter(x => !x.merged_into);
    if (members.length < 2) continue;
    const into = survivor(members, g.keep ? list[g.keep - 1] : null);
    for (const from of members) {
      if (from === into) continue;
      const facts = from.fact_count ?? 0;
      await t.mergeInto(from, into);
      merges.push({ from: from.id, from_name: from.name, into: into.id, into_name: into.name, facts, by: 'model' });
    }
  }
  log(`consolidate: ${list.length} theme(s) read, ${merges.length} merge(s)`);
  return { merges, failed: 0 };
}

/**
 * Carry the themes on file over to concepts (and tidy them): names that mean the same merge, then one
 * model pass merges the same problem said under different names. What a workspace with per-category
 * themes runs once. Dry unless `write`. Returns { merges, failed }.
 */
export async function consolidateThemes(db, ws, ask, { write = false, log = () => {}, themerOf = null } = {}) {
  const t = themerOf ?? themer(db, ws, { dry: !write });
  const byName = (await t.tidy(CONCEPT)).map(m => ({ ...m, by: 'name' }));
  const r = await consolidateConcepts(t, ask, { log });
  return { merges: [...byName, ...r.merges], failed: r.failed };
}

// ---- Rebuild ----

const CLEARED = new Set(['reader', 'embedding']);

/**
 * What a rebuild clears: every reader or embedding link of a concept (never a human's link, never a
 * competitor's), and every concept not named by a human that has no link left (with the merged rows
 * behind it). Returns { links, themes: Set ids, factCount: Map id → facts left, ignore } where
 * `ignore` is the themer option that makes a dry run read as if it were done.
 */
export async function rebuildPlan(db, ws) {
  const links = [];
  for (let from = 0; from < 400000; from += 1000) {
    const rows = must(await db.from('claim_themes').select('claim_id, category, theme_id, via').eq('workspace_id', ws)
      .order('claim_id').order('category').range(from, from + 999));
    links.push(...rows);
    if (rows.length < 1000) break;
  }
  const rows = must(await db.from('fact_themes').select('id, category, named_by, merged_into').eq('workspace_id', ws).neq('category', 'competitor'));
  const byId = new Map(rows.map(r => [r.id, r]));
  const clear = links.filter(l => byId.has(l.theme_id) && themeKind(l.category) === CONCEPT && CLEARED.has(l.via));
  const clearKey = new Set(clear.map(l => `${l.claim_id}|${l.category}`));
  const left = new Map();
  for (const l of links) if (byId.has(l.theme_id) && !clearKey.has(`${l.claim_id}|${l.category}`)) left.set(l.theme_id, new Set([...(left.get(l.theme_id) ?? []), l.claim_id]));
  const rootOf = (r) => { let cur = r; for (let hop = 0; hop < 12 && cur?.merged_into && byId.has(cur.merged_into); hop++) cur = byId.get(cur.merged_into); return cur; };
  const goes = (r) => r.named_by !== 'human' && !r.merged_into && !left.has(r.id);
  const themes = new Set(rows.filter(r => { const root = rootOf(r); return root && !root.merged_into && goes(root); }).map(r => r.id));
  const factCount = new Map([...left].filter(([id]) => !themes.has(id)).map(([id, s]) => [id, s.size]));
  return { links: clear, themes, factCount, ignore: { links: (l) => clearKey.has(`${l.claim_id}|${l.category}`), themes, factCount } };
}

/** Clear what the plan says. Links first, then the themes; facts left are recounted. */
export async function applyRebuild(db, ws, plan) {
  for (let i = 0; i < plan.links.length; i += CHUNK) {
    const part = plan.links.slice(i, i + CHUNK);
    for (const cat of [...new Set(part.map(l => l.category))]) {
      must(await db.from('claim_themes').delete().eq('workspace_id', ws).eq('category', cat).in('via', [...CLEARED])
        .in('claim_id', part.filter(l => l.category === cat).map(l => l.claim_id)));
    }
  }
  const ids = [...plan.themes];
  // Merged rows first, so nothing is left pointing at a deleted row.
  for (let i = 0; i < ids.length; i += CHUNK) must(await db.from('fact_themes').delete().eq('workspace_id', ws).not('merged_into', 'is', null).in('id', ids.slice(i, i + CHUNK)));
  for (let i = 0; i < ids.length; i += CHUNK) must(await db.from('fact_themes').delete().eq('workspace_id', ws).in('id', ids.slice(i, i + CHUNK)));
  for (const [id, n] of plan.factCount) must(await db.from('fact_themes').update({ fact_count: n, updated_at: new Date().toISOString() }).eq('workspace_id', ws).eq('id', id));
  return { links: plan.links.length, themes: ids.length };
}

// ---- The backfill ----

/**
 * Theme the facts already on file (GET-1845): carry the themes on file over to concepts, build the
 * catalog (stage A), assign every fact not yet themed against it (stage B), then merge names that mean
 * the same and run one consolidation pass. `rebuild` first clears what the reader and the embedding
 * path made (rebuildPlan). Dry unless `write`: a dry run keeps everything in memory, so later batches
 * see the themes it would make. Returns { counts, catalog, unthemed, failed_batches, carried, merges,
 * themes, rebuild }.
 */
export async function backfillReaderThemes(db, ws, ask, {
  write = false, batch = ASSIGN_BATCH, limit = null, cap = themeListCap(), sample = CATALOG_SAMPLE, consolidate = true, rebuild = false, log = () => {},
} = {}) {
  let cleared = null, ignore = null;
  if (rebuild) {
    const plan = await rebuildPlan(db, ws);
    cleared = { links: plan.links.length, themes: plan.themes.size };
    if (write) await applyRebuild(db, ws, plan);
    else ignore = plan.ignore;
    log(`rebuild: ${write ? 'cleared' : 'would clear'} ${cleared.links} link(s) and ${cleared.themes} theme(s)`);
  }
  const t = themer(db, ws, { dry: !write, ignore });

  // The themes on file, carried over to concepts first, so the catalog starts clean.
  const carried = consolidate ? await consolidateThemes(db, ws, ask, { themerOf: t, log }) : { merges: [], failed: 0 };

  const all = await loadFacts(db, ws);
  const done = new Set();
  for (let i = 0; i < all.length; i += CHUNK) {
    for (const r of must(await db.from('claim_themes').select('claim_id, category, via').eq('workspace_id', ws).in('claim_id', all.slice(i, i + CHUNK).map(f => f.id)))) {
      if (!ignore?.links?.(r)) done.add(`${r.claim_id}|${r.category}`);
    }
  }
  const facts = all.filter(f => !done.has(`${f.id}|${f.cat}`));
  const todo = limit ? facts.slice(0, limit) : facts;
  log(`${facts.length} fact(s) not in a theme yet${limit ? `, doing ${todo.length}` : ''}`);

  // A competitor named on the fact needs no model: its name is its theme.
  const named = todo.filter(f => f.cat === 'competitor' && (f.claim.value?.metadata?.market_entity_id || !isVagueName(f.entity)));
  if (named.length) await t.add(named.map(f => f.id));
  const namedIds = new Set(named.map(f => f.id));
  const rest = todo.filter(f => !namedIds.has(f.id));

  // Stage A: the catalog.
  const seeds = catalogList(await t.themesOf(CONCEPT), { cap }).filter(x => themeKind(x.category) === CONCEPT);
  const catalog = rest.length ? await buildCatalog(ask, sampleFacts(rest.filter(f => f.cat !== 'competitor'), sample), seeds, { log }) : seeds.map(s => ({ ...s, seed: true }));

  // Stage B: assign against it; a new theme joins the catalog.
  const pending = catalog.filter(c => !c.id);
  const catalogOf = async () => {
    const live = (await t.themesOf(CONCEPT)).filter(x => !x.merged_into);
    const have = new Set(live.map(x => themeNameKey(x.name)));
    return [...live, ...pending.filter(p => !have.has(themeNameKey(p.name))), ...(await t.themesOf('competitor')).filter(x => !x.merged_into)];
  };
  let unthemed = 0;
  const r = await assignFacts(ask, rest, catalogOf, { batch, cap: Math.max(cap, catalog.length), log, onBatch: async (part, mine) => {
    unthemed += part.length - mine.size;
    await t.add([...mine.keys()], { choices: mine, onlyChosen: true });
  } });

  // Names that mean the same, then one pass of the model over every concept.
  const merges = [];
  if (consolidate) {
    merges.push(...(await t.tidy(CONCEPT)).map(m => ({ ...m, by: 'name' })));
    merges.push(...(await consolidateConcepts(t, ask, { log })).merges);
  }

  return { counts: t.counts, catalog: await catalogReport(db, ws, t, catalog), unthemed, failed_batches: r.failed + carried.failed,
    carried: carried.merges, merges, themes: await themeReport(db, ws, t), rebuild: cleared };
}

/** The catalog as it ended: each entry's live theme, new or on file, with its definition. */
async function catalogReport(db, ws, t, catalog) {
  const live = (await t.themesOf(CONCEPT)).filter(x => !x.merged_into);
  const byKey = new Map(live.map(x => [themeNameKey(x.name), x]));
  const out = [];
  const seen = new Set();
  for (const c of [...catalog, ...live]) {
    const th = (c.id && t.liveTheme(c.id)) || byKey.get(themeNameKey(c.name)) || null;
    const key = th?.id ?? `pending:${themeNameKey(c.name)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ id: th?.id ?? null, name: th?.name ?? c.name, definition: th?.description ?? c.description ?? null, new: th ? t.createdIds.has(th.id) : !c.seed,
      facts: th?.fact_count ?? 0 });
  }
  return out.sort((a, b) => b.facts - a.facts || a.name.localeCompare(b.name));
}

/** Each live theme this run filed into, after the merges, with its facts, distinct accounts and facts per category. */
async function themeReport(db, ws, t) {
  const byTheme = new Map();
  for (const l of t.linked) {
    const live = t.liveTheme(l.theme_id) ?? { id: l.theme_id, name: '(unknown)', category: l.category };
    const have = byTheme.get(live.id) ?? { theme: live, links: [] };
    have.links.push(l);
    byTheme.set(live.id, have);
  }
  const accounts = await accountsOf(db, ws, t.linked.map(l => l.entity_id));
  return [...byTheme.values()].map(({ theme, links }) => {
    const by = {};
    for (const l of links) by[l.category] = (by[l.category] ?? 0) + 1;
    return { id: theme.id, kind: themeKind(theme.category), name: theme.name, new: t.createdIds.has(theme.id), facts: new Set(links.map(l => l.claim_id)).size,
      accounts: new Set(links.map(l => accounts.get(l.entity_id) ?? l.entity_id)).size, by_category: by };
  }).sort((a, b) => a.kind.localeCompare(b.kind) || b.accounts - a.accounts || b.facts - a.facts || a.name.localeCompare(b.name));
}

// ---- Stability ----

/**
 * How stable assignment is: build the catalog once (dry), then assign the same sample twice against
 * it and count the facts that got the same theme both times. Writes nothing. Returns { facts, same,
 * share, catalog, differ: [{ id, text, first, second }] }.
 */
export async function stabilityCheck(db, ws, ask, { sample = CATALOG_SAMPLE, batch = ASSIGN_BATCH, cap = themeListCap(), log = () => {} } = {}) {
  const t = themer(db, ws, { dry: true });
  const facts = sampleFacts((await loadFacts(db, ws)).filter(f => f.cat !== 'competitor'), sample);
  const seeds = catalogList(await t.themesOf(CONCEPT), { cap }).filter(x => themeKind(x.category) === CONCEPT);
  const catalog = await buildCatalog(ask, facts, seeds, { log });
  const fixed = async () => catalog;
  const one = await assignFacts(ask, facts, fixed, { batch, cap: Math.max(cap, catalog.length), log });
  const two = await assignFacts(ask, facts, fixed, { batch, cap: Math.max(cap, catalog.length), log });
  // A ref picks the same catalog entry by name too: entries not filed yet have no id.
  const keyOf = (c) => (c?.id ? choiceKey(c) : c?.name ? `name:${themeNameKey(c.name)}` : 'none');
  let same = 0;
  const differ = [];
  for (const f of facts) {
    const a = keyOf(one.choices.get(f.id)), b = keyOf(two.choices.get(f.id));
    if (a === b) same++;
    else differ.push({ id: f.id, text: clean(f.text, 120), first: one.choices.get(f.id)?.name ?? null, second: two.choices.get(f.id)?.name ?? null });
  }
  return { facts: facts.length, same, share: facts.length ? Math.round((same / facts.length) * 1000) / 1000 : null,
    catalog: catalog.map(c => ({ name: c.name, definition: c.description ?? null, seed: !!c.seed })), differ };
}
