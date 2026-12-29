// Themes (GET-1840): concept resolution, next to identity resolution.
//
// Identity resolution makes "dana@harborline.example" and "Dana Reyes" one person. Concept resolution
// makes "slow setup", "the first week was a slog" and "it took longer than you said" one THEME, so an
// agent can count it ("setup takes longer than promised: 9 accounts this quarter") without anyone
// defining it in code.
//
// Where it sits. The Pulse (memory/topics.mjs) already sorts facts into TOPICS: the subjects people
// keep coming back to ("Onboarding", "Customer portal"), named by the reader. A topic is too broad to
// count (everything said about onboarding) and its points (memory_beliefs) are per record. A theme is
// the countable level under it: one problem said, across every account, whatever kind of fact says it.
//
//   concept    a theme is a concept (fact_themes.category 'concept', since GET-1845): "Slow
//              onboarding" gathers a pain about it, an objection about it and an ask to fix it. The
//              fact keeps the category it was said as on its link (claim_themes.category: a claim
//              category, pain, objection, ..., or a Pulse tag, friction, bug, ...), so a theme still
//              counts "as a pain" (themeCounts by_category). A fact is in one concept: filed under its
//              category and a tag, both links point at the same theme. A row of an older per-category
//              theme (pain, objection, ...) reads as a concept.
//   join       a fact joins the nearest live concept when the cosine of its embedding
//              (claims.embedding, written by saveNote) and the theme's centroid clears JOIN, else it
//              starts a theme. Deterministic given the embeddings and the order facts arrive in
//              (said date, then id). No model.
//   competitor one theme per market entity (market_entities, GET-1049), not a cluster: a named
//              competitor resolves by name; a vague one ("the onboarding module in our CS platform")
//              resolves through what the same account is known to use (resolveVagueMention).
//   merge      themes whose centroids come within MERGE_AT merge, smaller into larger; the old row
//              keeps merged_into so an old id still finds its theme.
//   name       a new theme is named from its first fact (its chip label, else its first words). The
//              backfill can rename themes with enough facts through the workspace's model (nameThemes).
//   reader     (GET-1845) the reader names each fact's theme while it reads: an existing theme from the
//              workspace's catalog, or a new short name (engineV2/themeList.mjs). That choice comes
//              first (via 'reader'); a new name folds into a concept whose name means the same
//              (themeNameKey), else into the nearest by embedding when there are embeddings, else
//              starts a concept. The catalog for facts already on file: themes/catalog.mjs. Embeddings are optional: without them themes still form, and with them
//              tidy() merges themes that drifted apart. A fact the reader themed is never re-themed by
//              the embedding path (claim_themes is keyed by claim and category).
//
// Everything here is derived and rebuildable from claims: claim_themes is keyed (claim_id, category),
// so running again files nothing twice.

import { parseVector } from '../db/aboutUsClaims.js';
import { resolveMarketEntity, normalizeEntityName, canonicalEntityNames } from '../db/marketEntities.js';
import { themeNameKey, cleanThemeName, themeListCap, catalogList, CONCEPT, READER_THEME_CATEGORIES } from '../engineV2/themeList.mjs';

const must = ({ data, error }) => { if (error) throw error; return data ?? []; };
const CHUNK = 200;

/** Claim categories that group into themes (customer signals + internal team insights; clear decisions route straight to Brain DECISIONS.md). */
export const THEME_CATEGORIES = ['pain', 'objection', 'goal', 'requirement', 'blocker', 'risk_signal', 'expansion_signal', 'competitor', 'our_view'];
/** Pulse tags (memory_beliefs.tags) that group into themes: what buyers say about us. */
export const THEME_TAGS = ['friction', 'bug', 'feature_ask', 'praise', 'churn_risk', 'pricing', 'must_have', 'objection', 'pain', 'goal'];
const THEMED = new Set([...THEME_CATEGORIES, ...THEME_TAGS]);
/** Every key a theme can be filed under. */
export const THEME_KEYS = [...THEMED];

/** The cosine a fact needs with a theme's centroid to join it. ROOT_THEME_JOIN overrides. */
export const DEFAULT_JOIN = 0.6;
/** The cosine two themes' centroids need to merge. ROOT_THEME_MERGE overrides. */
export const DEFAULT_MERGE_AT = 0.85;
const envNum = (k, d) => { const v = Number(process.env[k]); return Number.isFinite(v) && v > 0 && v < 1 ? v : d; };
export const joinThreshold = () => envNum('ROOT_THEME_JOIN', DEFAULT_JOIN);
export const mergeThreshold = () => envNum('ROOT_THEME_MERGE', DEFAULT_MERGE_AT);

// ---- Pure parts ----

/** The theme keys a fact is filed under: its category when themed, and its themed Pulse tags. Pure. */
export function themeKeys(category, tags = []) {
  const out = [];
  const add = (k) => { const s = String(k ?? '').trim().toLowerCase(); if (THEMED.has(s) && !out.includes(s)) out.push(s); };
  if (THEME_CATEGORIES.includes(String(category ?? '').toLowerCase())) add(category);
  for (const t of tags ?? []) if (THEME_TAGS.includes(String(t ?? '').toLowerCase())) add(t);
  return out;
}

export function cosine(a, b) {
  if (!a || !b || a.length !== b.length) return 0;
  let d = 0, x = 0, y = 0;
  for (let i = 0; i < a.length; i++) { d += a[i] * b[i]; x += a[i] * a[i]; y += b[i] * b[i]; }
  return x && y ? d / Math.sqrt(x * y) : 0;
}
const unit = (v) => { const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)); return n ? v.map(x => x / n) : v; };
const round4 = (x) => Math.round(x * 1e4) / 1e4;

/** A centroid of n facts plus one more, kept unit length. Pure. */
export function nextCentroid(centroid, n, vec) {
  const v = unit(vec);
  if (!centroid || !n) return v;
  return unit(centroid.map((c, i) => c * n + v[i]));
}
/** The centroid of two merged themes, weighted by their facts. Pure. */
export function mergedCentroid(a, na, b, nb) {
  if (!a) return b; if (!b) return a;
  return unit(a.map((x, i) => x * Math.max(na, 1) + b[i] * Math.max(nb, 1)));
}

export const olderFirst = (x, y) => String(x.created_at ?? '').localeCompare(String(y.created_at ?? '')) || String(x.id).localeCompare(String(y.id));

/**
 * The theme a fact joins: the live theme with the highest cosine to its vector, when that clears the
 * threshold. Ties go to the older theme. Null means it starts a new one. Pure.
 */
export function nearestTheme(vec, themes, threshold = DEFAULT_JOIN) {
  let best = null;
  for (const t of [...themes].sort(olderFirst)) {
    if (t.merged_into || !t.centroid) continue;
    const s = cosine(vec, t.centroid);
    if (s >= threshold && (!best || s > best.similarity)) best = { theme: t, similarity: s };
  }
  return best;
}

export const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n).trim();
/** A new theme's name and one-line description, from its first fact. Pure. */
export function seedName(value) {
  const content = clean(value?.content, 400);
  const firstSentence = content.split(/(?<=[.!?])\s/)[0] ?? content;
  const label = clean(value?.label, 60);
  const words = firstSentence.replace(/[.!?]+$/, '').split(' ');
  const name = label || (words.length > 8 ? `${words.slice(0, 8).join(' ')}…` : words.join(' ')) || 'Untitled';
  return { name: name[0].toUpperCase() + name.slice(1), description: clean(firstSentence, 160) || null };
}

// ---- Competitor resolution ----

// Words that say what KIND of thing something is, or point at it, but never which one.
const GENERIC = new Set(['the', 'our', 'their', 'its', 'his', 'her', 'a', 'an', 'in', 'of', 'for', 'on', 'with', 'to', 'and', 'or', 'at', 'by',
  'module', 'tool', 'tools', 'platform', 'system', 'software', 'app', 'apps', 'product', 'products', 'solution', 'vendor', 'suite', 'feature',
  'current', 'existing', 'one', 'thing', 'they', 'we', 'them', 'us', 'use', 'using', 'uses', 'used', 'that', 'this', 'is', 'are', 'was', 'were',
  'has', 'have', 'had', 'new', 'old', 'built', 'part', 'inside', 'own', 'already', 'which', 'what', 'from', 'it', 'be', 'been', 'into', 'competitor']);
const words = (s) => normalizeEntityName(s).split(' ').filter(Boolean);
const distinctive = (s) => new Set(words(s).filter(w => w.length >= 2 && !GENERIC.has(w)));

/** A competitor's name that points at something rather than naming it ("our CS platform", "the tool"). Pure. */
export function isVagueName(name) {
  const s = String(name ?? '').trim();
  return !s || /^(our|their|its|his|her|the|a|an|current|existing|some|that|this|in-house|in house)\b/i.test(s);
}

/**
 * A vague competitor mention, resolved by what the same account is known to use (GET-1840). Kept
 * conservative: the mention must point at something the account HAS ("our", "their", "the", "current",
 * "existing"), and then either the account names exactly one competitor or tool, or exactly one of
 * the ones it names shares a distinctive word with the mention ("CS" in "our CS platform" and in "uses
 * Ember Desk as its CS platform"). Anything else stays unresolved. `candidates` are
 * [{ ref, name, texts }]. Pure.
 */
export function resolveVagueMention(text, candidates = []) {
  const t = String(text ?? '');
  if (!/\b(our|their|its|the|current|existing)\b/i.test(t)) return null;
  const list = [...new Map(candidates.filter(c => c?.ref).map(c => [c.ref, c])).values()];
  if (list.length === 1) return list[0];
  const want = distinctive(t);
  if (!want.size) return null;
  const hits = list.filter(c => [...distinctive([c.name, ...(c.texts ?? [])].join(' '))].some(w => want.has(w)));
  return hits.length === 1 ? hits[0] : null;
}

// ---- Reading ----

/** The account each entity belongs to: its company (works_at, current) or itself. */
export async function accountsOf(db, ws, entityIds) {
  const ids = [...new Set((entityIds ?? []).filter(Boolean))];
  const out = new Map(ids.map(id => [id, id]));
  for (let i = 0; i < ids.length; i += CHUNK) {
    const rows = must(await db.from('relationships').select('from_entity_id, to_entity_id').eq('workspace_id', ws).eq('type', 'works_at')
      .is('valid_to', null).in('from_entity_id', ids.slice(i, i + CHUNK)));
    const byPerson = new Map();
    for (const r of rows) byPerson.set(r.from_entity_id, [...(byPerson.get(r.from_entity_id) ?? []), r.to_entity_id]);
    for (const [p, cos] of byPerson) out.set(p, [...cos].sort()[0]);
  }
  return out;
}

export async function loadClaims(db, ws, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    out.push(...must(await db.from('claims').select('id, entity_id, property, value, embedding, valid_from, computed_at, invalid_at')
      .eq('workspace_id', ws).in('id', ids.slice(i, i + CHUNK))));
  }
  return out;
}
export const liveFact = (c) => !c.invalid_at && String(c.property ?? '').startsWith('note.') && !c.value?.metadata?.doc_type;
export const saidAt = (c) => c.valid_from ?? c.computed_at ?? null;

/** Each fact's Pulse tags, from the points (memory_beliefs) it backs. `entityId` narrows to one record's points. */
export async function tagsByClaim(db, ws, { entityId = null } = {}) {
  const out = new Map();
  for (let from = 0; from < 200000; from += 1000) {
    let q = db.from('memory_beliefs').select('id, tags, source_claim_ids').eq('workspace_id', ws).eq('status', 'current');
    if (entityId) q = q.eq('scope_entity_id', entityId);
    const rows = must(await q.range(from, from + 999));
    for (const b of rows) {
      const tags = (b.tags ?? []).filter(t => THEME_TAGS.includes(t));
      if (!tags.length) continue;
      for (const id of b.source_claim_ids ?? []) out.set(id, [...new Set([...(out.get(id) ?? []), ...tags])]);
    }
    if (rows.length < 1000) break;
  }
  return out;
}

const parseTheme = (t) => ({ ...t, centroid: parseVector(t.centroid) });

/** Follow merged_into to the live theme. */
export async function liveThemeId(db, ws, id) {
  let cur = id;
  for (let hop = 0; hop < 6 && cur; hop++) {
    const r = must(await db.from('fact_themes').select('id, merged_into').eq('workspace_id', ws).eq('id', cur))[0];
    if (!r) return null;
    if (!r.merged_into) return r.id;
    cur = r.merged_into;
  }
  return cur;
}

// ---- Writing ----

/** The kind of theme a key files into: a competitor theme for 'competitor', a concept for every other key. Pure. */
export const themeKind = (key) => (String(key ?? '').toLowerCase() === 'competitor' ? 'competitor' : CONCEPT);

/**
 * A themer: files facts into themes, keeping the workspace's themes in memory across calls so a
 * backfill in chunks (and a dry run, which writes nothing) sees the themes it just made.
 * Options: dry, threshold, claimTags (Map claim id → Pulse tags), resolveNames (create market entities
 * for named competitors; on by default when writing), ignore (a dry rebuild: { links(row) true for a
 * link it would clear, themes: Set of theme ids it would delete, factCount: Map theme id → facts left }).
 *
 * One concept per fact: a fact filed under several keys (its category and its Pulse tags) gets the
 * same concept theme under each, counted once in fact_count. A competitor theme is its own kind.
 */
export function themer(db, ws, { dry = false, threshold = joinThreshold(), claimTags = null, resolveNames = !dry, ignore = null } = {}) {
  const themes = new Map();      // kind (concept | competitor) → [theme]
  const seen = new Map();        // id → every theme this themer held, merged ones too (for a report)
  const counts = { facts: 0, linked: 0, joined: 0, created: 0, already: 0, no_embedding: 0, unresolved: 0, via_account: 0, reader: 0, reader_invalid: 0 };
  // What this themer filed, for a report: { claim_id, entity_id, category, theme_id, via }.
  const linked = [];
  const createdIds = new Set();
  let fake = 0;
  const now = () => new Date().toISOString();

  async function themesOf(key) {
    const kind = themeKind(key);
    if (themes.has(kind)) return themes.get(kind);
    let q = db.from('fact_themes').select('id, category, name, description, market_entity_id, centroid, fact_count, merged_into, first_said_at, last_said_at, created_at, named_by')
      .eq('workspace_id', ws).is('merged_into', null);
    // An old per-category row (pain, objection, ...) is a concept: it reads as one before the concept
    // migration has run.
    q = kind === 'competitor' ? q.eq('category', 'competitor') : q.neq('category', 'competitor');
    const rows = must(await q).map(parseTheme).filter(t => !ignore?.themes?.has(t.id))
      .map(t => (ignore?.factCount?.has(t.id) ? { ...t, fact_count: ignore.factCount.get(t.id) } : t));
    themes.set(kind, rows);
    for (const r of rows) seen.set(r.id, r);
    return rows;
  }

  /** A theme by id, followed through merges this themer made, when it is still live. */
  function liveTheme(id) {
    let t = seen.get(id);
    for (let hop = 0; hop < 12 && t?.merged_into; hop++) t = seen.get(t.merged_into);
    return t && !t.merged_into ? t : null;
  }

  async function create(key, fields) {
    const category = themeKind(key);
    const row = { workspace_id: ws, category, fact_count: 0, named_by: 'code', merged_into: null, ...fields };
    let saved;
    if (dry) saved = { id: `dry-theme-${++fake}`, created_at: new Date(Date.now() + fake).toISOString(), ...row };
    else {
      const { data, error } = await db.from('fact_themes').insert({ ...row, centroid: row.centroid ? JSON.stringify(row.centroid) : null }).select('*').single();
      // Another call made this competitor's theme a moment ago (the unique index): it is that one.
      if (error?.code === '23505' && row.market_entity_id) {
        const have = must(await db.from('fact_themes').select('*').eq('workspace_id', ws).eq('category', category)
          .eq('market_entity_id', row.market_entity_id).is('merged_into', null))[0];
        if (have) { const t = parseTheme(have); (await themesOf(category)).push(t); seen.set(t.id, t); return t; }
      }
      if (error) throw error;
      saved = data;
    }
    const t = parseTheme({ ...saved, centroid: row.centroid ?? null });
    (await themesOf(category)).push(t);
    counts.created++;
    createdIds.add(t.id);
    seen.set(t.id, t);
    return t;
  }

  async function bump(t, said, vec) {
    t.fact_count = (t.fact_count ?? 0) + 1;
    if (vec) t.centroid = nextCentroid(t.centroid, t.fact_count - 1, vec);
    if (said && (!t.first_said_at || said < t.first_said_at)) t.first_said_at = said;
    if (said && (!t.last_said_at || said > t.last_said_at)) t.last_said_at = said;
    if (dry) return;
    must(await db.from('fact_themes').update({ fact_count: t.fact_count, ...(vec ? { centroid: JSON.stringify(t.centroid) } : {}),
      first_said_at: t.first_said_at ?? null, last_said_at: t.last_said_at ?? null, updated_at: now() }).eq('workspace_id', ws).eq('id', t.id));
  }

  async function link(claim, category, theme, similarity, via) {
    if (!dry) {
      must(await db.from('claim_themes').upsert({ workspace_id: ws, claim_id: claim.id, category, theme_id: theme.id,
        similarity: similarity == null ? null : round4(similarity), via }, { onConflict: 'claim_id,category' }));
    }
    counts.linked++;
    linked.push({ claim_id: claim.id, entity_id: claim.entity_id ?? null, category, theme_id: theme.id, via });
  }

  // ---- competitors ----
  const refCache = new Map();
  async function entityRef(name, kind) {
    const key = `${kind}|${normalizeEntityName(name)}`;
    if (!normalizeEntityName(name)) return null;
    if (refCache.has(key)) return refCache.get(key);
    let ref = null;
    if (resolveNames) {
      try {
        const r = await resolveMarketEntity(db, ws, kind, name, {});
        if (r) ref = { ref: r.entityId, name: r.canonicalName, marketEntityId: r.entityId };
      } catch { ref = null; }
    }
    // Without writing a market entity (a dry run), the name's key stands in for it.
    if (!ref) ref = { ref: `name:${normalizeEntityName(name)}`, name: String(name).trim(), marketEntityId: null };
    refCache.set(key, ref);
    return ref;
  }
  async function refOfClaim(c) {
    const m = c.value?.metadata ?? {};
    const cat = c.value?.category;
    const name = cat === 'tech_stack' ? m.tool : m.entity;
    if (m.market_entity_id) {
      const canon = await canonicalEntityNames(db, ws, [m.market_entity_id]).catch(() => new Map());
      return { ref: m.market_entity_id, name: canon.get(m.market_entity_id) ?? String(name ?? '').trim(), marketEntityId: m.market_entity_id };
    }
    if (isVagueName(name)) return null;
    return entityRef(String(name), cat === 'tech_stack' ? 'tool' : 'competitor');
  }
  async function accountCandidates(c) {
    const acct = (await accountsOf(db, ws, [c.entity_id])).get(c.entity_id);
    const people = must(await db.from('relationships').select('from_entity_id').eq('workspace_id', ws).eq('type', 'works_at').is('valid_to', null)
      .eq('to_entity_id', acct)).map(r => r.from_entity_id);
    const members = [...new Set([acct, c.entity_id, ...people])];
    const rows = [];
    for (let i = 0; i < members.length; i += CHUNK) {
      rows.push(...must(await db.from('claims').select('id, entity_id, property, value, invalid_at').eq('workspace_id', ws)
        .in('entity_id', members.slice(i, i + CHUNK)).in('value->>category', ['competitor', 'tech_stack']).is('invalid_at', null)));
    }
    const out = new Map();
    for (const r of rows.filter(r => r.id !== c.id && liveFact(r))) {
      const ref = await refOfClaim(r);
      if (!ref) continue;
      const have = out.get(ref.ref) ?? { ...ref, texts: [] };
      have.texts.push(String(r.value?.content ?? ''));
      out.set(ref.ref, have);
    }
    return [...out.values()];
  }
  async function knownCompetitorTheme(ref) {
    const list = await themesOf('competitor');
    return list.find(x => !x.merged_into && (ref.marketEntityId ? x.market_entity_id === ref.marketEntityId : !x.market_entity_id && normalizeEntityName(x.name) === ref.ref.replace(/^name:/, ''))) ?? null;
  }
  async function competitorTheme(ref) {
    let t = await knownCompetitorTheme(ref);
    if (!t) t = await create('competitor', { name: ref.name, description: `Every mention of ${ref.name}.`, market_entity_id: ref.marketEntityId, centroid: null });
    return t;
  }

  /**
   * The reader's theme for one fact (GET-1845): an existing theme by id, or a new name. A choice of
   * the other kind (a competitor picked for a pain, a concept for a competitor) is not used. A new
   * name reuses a live concept whose name means the same (themeNameKey), else the nearest by embedding
   * when the fact has one, else starts a concept, described by the catalog's definition when it came
   * from one, else by its first fact. Returns the theme, or null when the choice cannot be used.
   */
  async function readerTheme(c, key, choice) {
    const kind = themeKind(key);
    const list = await themesOf(kind);
    if (choice?.category && themeKind(choice.category) !== kind) { counts.reader_invalid++; return null; }
    if (choice?.id) {
      const t = list.find(x => x.id === choice.id && !x.merged_into) ?? liveTheme(choice.id);
      if (t && themeKind(t.category) === kind) return t;
      if (!choice.name) { counts.reader_invalid++; return null; }
    }
    const name = cleanThemeName(choice?.name);
    if (!name) return null;
    if (kind === 'competitor') {
      if (isVagueName(name)) return null;
      return competitorTheme(await entityRef(name, 'competitor'));
    }
    const nameKey = themeNameKey(name);
    const same = list.filter(x => !x.merged_into && themeNameKey(x.name) === nameKey).sort((a, b) => (b.fact_count ?? 0) - (a.fact_count ?? 0) || olderFirst(a, b))[0];
    if (same) return same;
    const vec = parseVector(c.embedding);
    const near = vec ? nearestTheme(vec, list, threshold) : null;
    if (near) return near.theme;
    const description = clean(choice?.definition, 200) || seedName(c.value).description;
    return create(kind, { name, description, centroid: null, named_by: 'model' });
  }

  /**
   * File these facts (claim ids) into themes. Returns the running counts. `choices` (GET-1845): Map
   * claim id → the reader's theme ({ id } or { name }), tried first. `onlyChosen`: file only the facts
   * with a choice, under their category (what the filing does right after a read; the live hook then
   * files the rest, and skips these).
   */
  async function add(claimIds, { choices = null, onlyChosen = false } = {}) {
    const ids = [...new Set((claimIds ?? []).filter(id => id && !String(id).startsWith('dry:')))];
    if (!ids.length) return counts;
    const claims = (await loadClaims(db, ws, ids)).filter(liveFact)
      .sort((a, b) => String(saidAt(a) ?? '').localeCompare(String(saidAt(b) ?? '')) || String(a.id).localeCompare(String(b.id)));
    const done = new Set();
    const conceptOf = new Map();   // claim id → { theme, via, similarity }: the one concept the fact is in
    await themesOf(CONCEPT);
    for (let i = 0; i < ids.length; i += CHUNK) {
      for (const r of must(await db.from('claim_themes').select('claim_id, category, theme_id, via').eq('workspace_id', ws).in('claim_id', ids.slice(i, i + CHUNK)))) {
        if (ignore?.links?.(r)) continue;
        done.add(`${r.claim_id}|${r.category}`);
        const t = themeKind(r.category) === CONCEPT ? liveTheme(r.theme_id) : null;
        if (t && !conceptOf.has(r.claim_id)) conceptOf.set(r.claim_id, { theme: t, via: r.via, similarity: null });
      }
    }
    for (const c of claims) {
      const choice = choices?.get(c.id) ?? null;
      const cat = String(c.value?.category ?? '').toLowerCase();
      if (onlyChosen && !choice) continue;
      const keys = onlyChosen ? themeKeys(cat, []) : themeKeys(cat, claimTags?.get(c.id) ?? []);
      if (!keys.length) continue;
      counts.facts++;
      const said = saidAt(c);
      for (const k of keys) {
        if (done.has(`${c.id}|${k}`)) { counts.already++; continue; }
        const mine = choice && themeKind(k) === themeKind(cat) ? choice : null;
        if (k === 'competitor') {
          // A competitor named on the fact that already has its theme resolves by its name. Otherwise the
          // reader's choice comes first: a vague or descriptive name ("the notes module in our coaching
          // platform") is the competitor the reader recognised.
          let ref = await refOfClaim(c), via = 'entity';
          const known = ref ? await knownCompetitorTheme(ref) : null;
          if (!known && mine) {
            const t = await readerTheme(c, k, mine);
            if (t) { await bump(t, said, null); await link(c, k, t, null, 'reader'); counts.reader++; done.add(`${c.id}|${k}`); continue; }
          }
          if (!ref) {
            const m = c.value?.metadata ?? {};
            const hit = resolveVagueMention([m.entity, c.value?.content].filter(Boolean).join(' '), await accountCandidates(c));
            if (hit) { ref = hit; via = 'account'; counts.via_account++; }
          }
          if (!ref) { counts.unresolved++; continue; }
          const t = await competitorTheme(ref);
          await bump(t, said, null);
          await link(c, k, t, null, via);
          done.add(`${c.id}|${k}`);
          continue;
        }
        // The fact is in a concept already (under another key): the same concept, counted once.
        const have = conceptOf.get(c.id);
        const haveLive = have ? liveTheme(have.theme.id) ?? have.theme : null;
        if (haveLive) {
          await link(c, k, haveLive, have.similarity, have.via);
          done.add(`${c.id}|${k}`);
          continue;
        }
        if (mine) {
          const t = await readerTheme(c, k, mine);
          if (t) {
            await bump(t, said, parseVector(c.embedding));
            await link(c, k, t, null, 'reader');
            counts.reader++;
            conceptOf.set(c.id, { theme: t, via: 'reader', similarity: null });
            done.add(`${c.id}|${k}`);
            continue;
          }
        }
        if (onlyChosen) continue;
        const vec = parseVector(c.embedding);
        if (!vec) { counts.no_embedding++; continue; }
        const near = nearestTheme(vec, await themesOf(CONCEPT), threshold);
        let t, sim;
        if (near) { t = near.theme; sim = near.similarity; counts.joined++; }
        else { t = await create(CONCEPT, { ...seedName(c.value), centroid: null }); sim = 1; }
        await bump(t, said, vec);
        await link(c, k, t, sim, 'embedding');
        conceptOf.set(c.id, { theme: t, via: 'embedding', similarity: sim });
        done.add(`${c.id}|${k}`);
      }
    }
    return counts;
  }

  /**
   * Merge concepts that mean the same, in one pass: first names that fold to the same key, then
   * centroids within mergeAt (biggest, then oldest, first; each merges into the nearest survivor it
   * clears, else survives). Deterministic. Competitor themes never merge here. Returns merges.
   */
  async function tidy(key = CONCEPT, mergeAt = mergeThreshold()) {
    const kind = themeKind(key);
    if (kind === 'competitor') return [];
    const bigFirst = (a, b) => (b.fact_count ?? 0) - (a.fact_count ?? 0) || olderFirst(a, b);
    const merges = [];
    const byKey = new Map();
    for (const t of [...(await themesOf(kind))].filter(t => !t.merged_into && !t.market_entity_id).sort(bigFirst)) {
      const nameKey = themeNameKey(t.name);
      const into = nameKey && byKey.get(nameKey);
      if (!into) { if (nameKey) byKey.set(nameKey, t); continue; }
      const facts = t.fact_count ?? 0;
      await mergeInto(t, into);
      merges.push({ from: t.id, into: into.id, similarity: null, by: 'name', from_name: t.name, into_name: into.name, facts });
    }
    const list = (await themesOf(kind)).filter(t => !t.merged_into && t.centroid && !t.market_entity_id);
    const order = [...list].sort(bigFirst);
    const survivors = [];
    for (const t of order) {
      let best = null;
      for (const s of survivors) { const sim = cosine(t.centroid, s.centroid); if (sim >= mergeAt && (!best || sim > best.sim)) best = { s, sim }; }
      if (!best) { survivors.push(t); continue; }
      const facts = t.fact_count ?? 0;
      await mergeInto(t, best.s);
      merges.push({ from: t.id, into: best.s.id, similarity: round4(best.sim), by: 'embedding', from_name: t.name, into_name: best.s.name, facts });
    }
    themes.set(kind, (themes.get(kind) ?? []).filter(t => !t.merged_into));
    return merges;
  }

  async function mergeInto(from, into) {
    into.centroid = mergedCentroid(into.centroid, into.fact_count ?? 0, from.centroid, from.fact_count ?? 0);
    into.fact_count = (into.fact_count ?? 0) + (from.fact_count ?? 0);
    if (from.first_said_at && (!into.first_said_at || from.first_said_at < into.first_said_at)) into.first_said_at = from.first_said_at;
    if (from.last_said_at && (!into.last_said_at || from.last_said_at > into.last_said_at)) into.last_said_at = from.last_said_at;
    from.merged_into = into.id;
    seen.set(from.id, from);
    seen.set(into.id, into);
    counts.merged = (counts.merged ?? 0) + 1;
    if (dry) return;
    must(await db.from('claim_themes').update({ theme_id: into.id }).eq('workspace_id', ws).eq('theme_id', from.id));
    must(await db.from('fact_themes').update({ merged_into: into.id }).eq('workspace_id', ws).eq('merged_into', from.id));
    must(await db.from('fact_themes').update({ merged_into: into.id, fact_count: 0, updated_at: now() }).eq('workspace_id', ws).eq('id', from.id));
    must(await db.from('fact_themes').update({ centroid: into.centroid ? JSON.stringify(into.centroid) : null, fact_count: into.fact_count,
      first_said_at: into.first_said_at ?? null, last_said_at: into.last_said_at ?? null, updated_at: now() }).eq('workspace_id', ws).eq('id', into.id));
  }

  /** Every theme of a key's kind this themer has held, merged ones too. */
  const themesAll = (key) => [...seen.values()].filter(t => themeKind(t.category) === themeKind(key));

  return { add, tidy, counts, themesOf, themesAll, liveTheme, mergeInto, create, linked, createdIds };
}

/**
 * The workspace's catalog the reader picks from (GET-1845): live concepts most used first, at most
 * themeListCap() (120), then live competitors (catalogList). [] when the tables are not there yet.
 */
export async function themeList(db, ws, { cap = themeListCap() } = {}) {
  try {
    const rows = must(await db.from('fact_themes').select('id, category, name, description, fact_count, merged_into').eq('workspace_id', ws)
      .is('merged_into', null).limit(20000));
    return catalogList(rows, { cap }).map(({ merged_into, ...t }) => t);
  } catch (e) {
    if (!themesMissing(e)) console.warn('[THEMES] theme list not read:', e?.message ?? e);
    return [];
  }
}

/**
 * Link just-filed facts to the themes the reader named (GET-1845). `choices` Map claim id → { id } or
 * { name }. Awaited by the filing, so the live hook that runs next finds them themed and leaves them.
 * Never throws: a failure is logged and the embedding path themes the facts as before.
 */
export async function fileReaderThemes(db, ws, choices, opts = {}) {
  if (!choices?.size) return null;
  try {
    return await themer(db, ws, opts).add([...choices.keys()], { choices, onlyChosen: true });
  } catch (e) {
    if (!themesMissing(e)) console.warn('[THEMES] reader themes not filed:', e?.message ?? e);
    return null;
  }
}

/** File a set of just-written facts into themes. Never throws: a failure is logged and returns null. */
export async function themeClaims(db, ws, claimIds, opts = {}) {
  try {
    return await themer(db, ws, opts).add(claimIds);
  } catch (e) {
    if (!themesMissing(e)) console.warn('[THEMES] not filed:', e?.message ?? e);
    return null;
  }
}

/** A record's facts, filed under the Pulse tags its points just got (after a topics run). Never throws. */
export async function themeRecordTags(db, ws, entityId, opts = {}) {
  try {
    const claimTags = await tagsByClaim(db, ws, { entityId });
    if (!claimTags.size) return null;
    return await themer(db, ws, { ...opts, claimTags }).add([...claimTags.keys()]);
  } catch (e) {
    if (!themesMissing(e)) console.warn('[THEMES] tags not filed:', e?.message ?? e);
    return null;
  }
}

/** Merge one theme into another by hand (or from a model's verdict). The old id keeps pointing at the new one. */
export async function mergeThemes(db, ws, fromId, intoId) {
  if (!fromId || !intoId || fromId === intoId) throw new Error('two different themes');
  const rows = must(await db.from('fact_themes').select('*').eq('workspace_id', ws).in('id', [fromId, intoId])).map(parseTheme);
  const from = rows.find(r => r.id === fromId), into = rows.find(r => r.id === intoId);
  if (!from || !into) throw new Error('theme not found');
  if (themeKind(from.category) !== themeKind(into.category)) throw new Error('a concept and a competitor do not merge');
  if (into.merged_into) throw new Error('merge into a live theme');
  await themer(db, ws).mergeInto(from, into);
  return { from: fromId, into: intoId };
}

/** The tables are not there yet (migration not applied): theming no-ops. */
export const themesMissing = (e) => ['42P01', 'PGRST205'].includes(e?.code) || /(fact|claim)_themes/.test(String(e?.message ?? '')) && /does not exist|schema cache|could not find/i.test(String(e?.message ?? ''));

/**
 * Theme every live fact of a workspace (GET-1840 backfill). Dry unless `write`. Idempotent: facts
 * already in a theme of a category are skipped. Ends with a tidy (merge) pass per category.
 */
export async function backfillThemes(db, ws, { write = false, threshold = joinThreshold(), mergeAt = mergeThreshold(), log = () => {} } = {}) {
  const claimTags = await tagsByClaim(db, ws);
  const t = themer(db, ws, { dry: !write, threshold, claimTags });
  const ids = new Set(claimTags.keys());
  for (let from = 0; from < 400000; from += 1000) {
    const rows = must(await db.from('claims').select('id').eq('workspace_id', ws).like('property', 'note.%').is('invalid_at', null)
      .in('value->>category', THEME_CATEGORIES).order('id').range(from, from + 999));
    for (const r of rows) ids.add(r.id);
    if (rows.length < 1000) break;
  }
  const all = [...ids].sort();
  for (let i = 0; i < all.length; i += CHUNK) {
    await t.add(all.slice(i, i + CHUNK));
    log(`themed ${Math.min(i + CHUNK, all.length)}/${all.length}`);
  }
  const merges = await t.tidy(CONCEPT, mergeAt);
  const live = [];
  for (const k of [CONCEPT, 'competitor']) for (const th of await t.themesOf(k)) if (!th.merged_into) live.push({ id: th.id, category: k, name: th.name, facts: th.fact_count });
  return { counts: t.counts, merges, themes: live };
}

// ---- Naming through the model ----

/** The prompt that names themes from a sample of their facts. Pure. */
export function buildThemeNamePrompt(themes) {
  const blocks = themes.map((t, i) => `${i + 1}. [${t.category}]\n${(t.samples ?? []).map(s => `   - ${clean(s, 220)}`).join('\n')}`).join('\n');
  return `Each numbered group below is facts from different customer conversations that say the same thing. Name each group.

For each: a short name (at most 6 words, plain, sentence case, the thing itself: "Setup takes longer than promised", never "Onboarding feedback") and one line saying what the facts have in common.

Groups:
${blocks}

Reply with JSON only: {"names":[{"n":1,"name":"...","description":"..."}]}`;
}

/** The names from the reply, by position. Pure. */
export function parseThemeNames(text, themes) {
  const s = String(text ?? '');
  const start = s.indexOf('{'), end = s.lastIndexOf('}');
  if (start < 0 || end <= start) return new Map();
  let o; try { o = JSON.parse(s.slice(start, end + 1)); } catch { return new Map(); }
  const out = new Map();
  for (const r of Array.isArray(o?.names) ? o.names : []) {
    const t = themes[Number(r?.n) - 1];
    const name = clean(r?.name, 60);
    if (t && name) out.set(t.id, { name, description: clean(r?.description, 200) || null });
  }
  return out;
}

/** Rename code-named themes with at least minFacts facts, through `ask(prompt, feature)`. Never competitors. */
export async function nameThemes(db, ws, ask, { minFacts = 3, limit = 40, dry = false } = {}) {
  const themes = must(await db.from('fact_themes').select('id, category, name, fact_count, named_by, merged_into').eq('workspace_id', ws)
    .eq('named_by', 'code').is('merged_into', null))
    .filter(t => t.category !== 'competitor' && (t.fact_count ?? 0) >= minFacts)
    .sort((a, b) => (b.fact_count ?? 0) - (a.fact_count ?? 0) || String(a.id).localeCompare(String(b.id))).slice(0, limit);
  if (!themes.length) return { named: 0 };
  for (const t of themes) {
    const links = must(await db.from('claim_themes').select('claim_id').eq('workspace_id', ws).eq('theme_id', t.id).limit(6));
    t.samples = (await loadClaims(db, ws, links.map(l => l.claim_id))).map(c => c.value?.content).filter(Boolean);
  }
  const names = parseThemeNames(await ask(buildThemeNamePrompt(themes), 'themes_name'), themes);
  if (!dry) for (const [id, n] of names) must(await db.from('fact_themes').update({ ...n, named_by: 'model', updated_at: new Date().toISOString() }).eq('workspace_id', ws).eq('id', id));
  return { named: names.size, names: [...names].map(([id, n]) => ({ id, ...n })) };
}

// The reader's themes for facts already on file, the catalog and the consolidation: themes/catalog.mjs.

// ---- Serving: count and read themes ----

const inPeriod = (said, since, until) => (!since || (said && said >= since)) && (!until || (said && said < until));

/**
 * The themes of a workspace with how many facts and distinct accounts back each, in a period, counting
 * only facts the reader may see (`visibleFacts`; null means every fact). A theme is a concept across
 * categories: its facts and accounts count every category, and `by_category` splits its facts by the
 * category they were said as ({ pain: 4, objection: 2 }; a fact filed under a category and a Pulse tag
 * counts under each). `category` counts only the facts said as that category (or tag), and leaves out
 * themes with none. `kind` is concept or competitor (`category` on a theme row says the same, kept for
 * older readers). The counts are the semantic layer's theme_facts and theme_accounts (metrics/index.mjs).
 */
export async function themeCounts(db, ws, { category = null, since = null, until = null, visibleFacts = null, limit = 50 } = {}) {
  const themes = must(await db.from('fact_themes').select('id, category, name, description, market_entity_id, merged_into, created_at').eq('workspace_id', ws).is('merged_into', null));
  if (!themes.length) return [];
  const byId = new Map(themes.map(t => [t.id, t]));
  const links = [];
  for (let from = 0; from < 400000; from += 1000) {
    let lq = db.from('claim_themes').select('claim_id, theme_id, category').eq('workspace_id', ws);
    if (category) lq = lq.eq('category', category);
    const rows = must(await lq.order('claim_id').order('category').range(from, from + 999));
    links.push(...rows.filter(l => byId.has(l.theme_id)));
    if (rows.length < 1000) break;
  }
  const facts = new Map((await loadClaims(db, ws, [...new Set(links.map(l => l.claim_id))])).filter(liveFact).map(c => [c.id, c]));
  const accounts = await accountsOf(db, ws, [...facts.values()].map(c => c.entity_id));
  const agg = new Map();
  for (const l of links) {
    const c = facts.get(l.claim_id);
    if (!c || (visibleFacts && !visibleFacts.has(c.id)) || !inPeriod(saidAt(c), since, until)) continue;
    const a = agg.get(l.theme_id) ?? { facts: new Set(), accounts: new Set(), by: new Map(), first: null, last: null };
    a.facts.add(c.id);
    a.accounts.add(accounts.get(c.entity_id) ?? c.entity_id);
    const by = a.by.get(l.category) ?? new Set();
    by.add(c.id);
    a.by.set(l.category, by);
    const said = saidAt(c);
    if (said && (!a.first || said < a.first)) a.first = said;
    if (said && (!a.last || said > a.last)) a.last = said;
    agg.set(l.theme_id, a);
  }
  return [...agg].map(([id, a]) => {
    const t = byId.get(id);
    const kind = themeKind(t.category);
    const byCategory = Object.fromEntries([...a.by].map(([k, s]) => [k, s.size]).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])));
    return { id, kind, category: kind, name: t.name, description: t.description ?? null, facts: a.facts.size, accounts: a.accounts.size,
      by_category: byCategory, first_said_at: a.first, last_said_at: a.last };
  }).sort((x, y) => y.accounts - x.accounts || y.facts - x.facts || String(y.last_said_at ?? '').localeCompare(String(x.last_said_at ?? '')) || x.name.localeCompare(y.name))
    .slice(0, limit);
}

/**
 * One theme and its facts, newest first (an old, merged id finds its theme). Only facts the reader may
 * see; a fact on a record the reader may not open (`hidden`, `anonFacts`) shows without its record.
 * Each fact carries the category it was said as; `by_category` counts them.
 */
export async function themePage(db, ws, themeId, { visibleFacts = null, anonFacts = null, hidden = null, names = new Map(), since = null, until = null, limit = 50 } = {}) {
  const id = await liveThemeId(db, ws, themeId);
  if (!id) return null;
  const t = must(await db.from('fact_themes').select('id, category, name, description, created_at').eq('workspace_id', ws).eq('id', id))[0];
  if (!t) return null;
  const links = must(await db.from('claim_themes').select('claim_id, category, similarity, via').eq('workspace_id', ws).eq('theme_id', id));
  // A fact filed under its category and a Pulse tag: its own category speaks for it.
  const linkOf = new Map();
  for (const l of links) if (!linkOf.has(l.claim_id) || READER_THEME_CATEGORIES.includes(l.category)) linkOf.set(l.claim_id, l);
  const claims = (await loadClaims(db, ws, [...linkOf.keys()])).filter(c => liveFact(c) && (!visibleFacts || visibleFacts.has(c.id)) && inPeriod(saidAt(c), since, until));
  const accounts = await accountsOf(db, ws, claims.map(c => c.entity_id));
  const open = (eid, cid) => !(hidden?.has(eid) || anonFacts?.has(cid));
  const factCategory = (c) => String(c.value?.category ?? '').toLowerCase() || linkOf.get(c.id)?.category || null;
  const facts = claims.sort((a, b) => String(saidAt(b) ?? '').localeCompare(String(saidAt(a) ?? '')) || String(a.id).localeCompare(String(b.id)))
    .map(c => {
      const acct = accounts.get(c.entity_id) ?? c.entity_id;
      return { id: c.id, text: c.value?.content ?? '', category: factCategory(c), said_at: saidAt(c), similarity: linkOf.get(c.id)?.similarity ?? null, via: linkOf.get(c.id)?.via ?? null,
        record: open(c.entity_id, c.id) ? { id: c.entity_id, name: names.get(c.entity_id) ?? null } : null,
        account: open(acct, c.id) ? { id: acct, name: names.get(acct) ?? null } : null };
    });
  const byCategory = {};
  for (const f of facts) if (f.category) byCategory[f.category] = (byCategory[f.category] ?? 0) + 1;
  const accountSet = new Set(claims.map(c => accounts.get(c.entity_id) ?? c.entity_id));
  const kind = themeKind(t.category);
  return { id: t.id, ...(t.id !== themeId ? { merged_from: themeId } : {}), kind, category: kind, name: t.name, description: t.description ?? null,
    facts_count: facts.length, accounts: accountSet.size, by_category: byCategory, facts: facts.slice(0, limit) };
}
