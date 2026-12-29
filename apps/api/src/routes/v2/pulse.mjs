// GET /v2/pulse (GET-1284): the workspace's Pulse for agents, the same memory people read on the
// Memory page and a record's Profile. Auth is the pk_ API key or an OAuth token (verifyApiKey), and
// the reader is the key's person: a point shows only when they may read the facts behind it
// (viewerScope, shared with /api/memory-topics), so an agent never reads more than its person.
//
//   GET /v2/pulse                    { topics }            every shared topic, newest talked about first
//   GET /v2/pulse?q=pricing          { topics, points }    topics and points that match the words
//   GET /v2/pulse?topic=<name|id>    { topic }             one topic's page
//   GET /v2/pulse?focus=<id|email|domain|linkedin>        { record, topics }   one person's or account's Pulse
//   GET /v2/pulse?tag=objection[&q=]  { points }          every point of one kind, across topics (GET-1298)
//                                                          objection: a buyer's only (GET-1386); &side=all adds everyone's
//   GET /v2/pulse?themes=<category|all>[&since=&until=]  { themes }   facts that say the same thing, counted (GET-1840):
//                                                          each theme with its facts and distinct accounts in the period
//   GET /v2/pulse?theme=<id>[&since=&until=]             { theme }    one theme and its facts (an old, merged id finds it)

import { Router } from 'express';
import { getSupabaseClient, detectIdentifier, memoryTopics, buyerObjectionPointIds, factThemes, METRICS } from '@useroothq/core';
import { resolveFocusFor, requestHidden } from '../../lib/visibility.mjs';
import { viewerScope, readerRecordTopics } from '../api/memoryTopics.mjs';

const { topicList, topicPage, searchPoints } = memoryTopics;
export const pulseV2Router = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ALLOWED = new Set(['q', 'topic', 'focus', 'limit', 'tag', 'side', 'themes', 'theme', 'since', 'until']);
const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The words of a search, lower case, two letters or more. Pure, for the tests. */
// Words that carry no subject (GET-1304): an agent writes "how did Root start OR origin OR began",
// and requiring "how", "did" and "OR" in a point found nothing.
const FILLER = new Set(['or', 'and', 'not', 'the', 'a', 'an', 'of', 'to', 'in', 'on', 'for', 'with', 'by', 'at', 'is', 'are', 'was', 'were',
  'be', 'been', 'it', 'its', 'we', 'our', 'us', 'you', 'your', 'they', 'their', 'he', 'she', 'his', 'her', 'how', 'what', 'why', 'when',
  'where', 'who', 'which', 'did', 'do', 'does', 'has', 'have', 'had', 'about', 'from', 'this', 'that', 'there', 'any', 'all', 'some']);
export function searchWords(q) {
  const words = String(q ?? '').toLowerCase().split(/[^\p{L}\p{N}$€£%.-]+/u).map(w => w.replace(/^[.-]+|[.-]+$/g, '')).filter(w => w.length >= 2 && !FILLER.has(w));
  return [...new Set(words)];
}

/** How many of the words a text holds (GET-1304): a search ranks by this instead of needing all. Pure. */
export function wordScore(text, words) {
  const t = String(text ?? '').toLowerCase();
  return words.reduce((n, w) => n + (t.includes(w) ? 1 : 0), 0);
}
/** Enough words to count as a hit: one for a one- or two-word search, else two. Pure. */
export const enoughWords = (words) => Math.min(2, Math.max(1, words.length - 1));

/** The tags a search names: "objections" → objection, "feature asks" → feature_ask, "buying signals". Pure. */
export function tagWords(q) {
  const t = String(q ?? '').toLowerCase().replace(/[^\p{L} ]+/gu, ' ');
  const one = (w) => w.replace(/ies$/, 'y').replace(/s$/, '');
  const words = t.split(/\s+/).filter(Boolean).map(one);
  // Two-word kinds first ("churn risks" is churn_risk, not risk), and their words are used up.
  const keys = new Set(memoryTopics.PULSE_TAGS.map(k => k.key));
  const used = new Set();
  const out = [];
  for (let i = 0; i < words.length - 1; i++) {
    const pair = `${words[i]}_${words[i + 1]}`;
    if (keys.has(pair)) { out.push(pair); used.add(i); used.add(i + 1); }
  }
  return [...out, ...words.filter((_, i) => !used.has(i))];
}

/** Does a text hold every word of the search? */
export function matchesAll(text, words) {
  const t = String(text ?? '').toLowerCase();
  return words.length > 0 && words.every(w => t.includes(w));
}

const DATE = /^\d{4}-\d{2}-\d{2}(T[\d:.]+(Z|[+-]\d{2}:?\d{2})?)?$/;
/**
 * The themes part of the Pulse (GET-1840): `themes` lists a category's themes (or all) with how many
 * facts and distinct accounts back each in the period; `theme` opens one. Counts only what the reader
 * may see (`scope`, viewerScope). Returns { status, body }.
 */
export async function themesResponse(db, ws, { themes, theme, since, until, limit = 20 }, scope) {
  for (const d of [since, until]) if (d && !DATE.test(d)) return { status: 400, body: { error: 'invalid_period', detail: 'since and until are dates: YYYY-MM-DD' } };
  const definitions = { facts: METRICS.theme_facts.definition(), accounts: METRICS.theme_accounts.definition() };
  const period = { since: since ?? null, until: until ?? null };
  if (theme) {
    if (!UUID.test(theme)) return { status: 400, body: { error: 'invalid_theme', detail: 'a theme id from search { themes }' } };
    const page = await factThemes.themePage(db, ws, theme, { visibleFacts: scope.visibleFacts, anonFacts: scope.anonFacts, hidden: scope.hidden,
      names: scope.names, since, until, limit: Math.max(limit, 50) });
    if (!page) return { status: 404, body: { error: 'theme_not_found' } };
    return { status: 200, body: { theme: page, period, definitions } };
  }
  const category = themes === 'all' ? null : String(themes).toLowerCase();
  if (category && !factThemes.THEME_KEYS.includes(category)) return { status: 400, body: { error: 'unknown_category', supported: ['all', ...factThemes.THEME_KEYS] } };
  const list = await factThemes.themeCounts(db, ws, { category, since, until, visibleFacts: scope.visibleFacts, limit });
  return { status: 200, body: { category: category ?? 'all', period, themes: list, definitions } };
}

pulseV2Router.get('/', async (req, res) => {
  try {
    const unknown = Object.keys(req.query ?? {}).filter(k => !ALLOWED.has(k));
    if (unknown.length) return res.status(400).json({ error: 'unknown_query_param', supported: [...ALLOWED] });
    const db = getSupabaseClient();
    const ws = req.workspaceId;
    const c = { db, ws };
    const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 100);

    // Themes (GET-1840): facts that say the same thing, counted across accounts.
    const themesArg = str(req.query.themes), themeArg = str(req.query.theme);
    if (themesArg || themeArg) {
      const r = await themesResponse(db, ws, { themes: themesArg, theme: themeArg, since: str(req.query.since), until: str(req.query.until), limit },
        await viewerScope(c, req));
      return res.status(r.status).json(r.body);
    }

    // One person or account.
    const focus = str(req.query.focus);
    if (focus) {
      if (!detectIdentifier(focus)) return res.status(400).json({ error: 'invalid_focus', detail: 'an entity id, email, LinkedIn URL or domain, not a bare name' });
      const r = await resolveFocusFor(req, db, ws, focus);
      if (r?.status !== 'resolved' || (await requestHidden(db, ws, req)).has(r.entity_id)) return res.status(404).json({ error: 'focus_not_found' });
      const scope = await viewerScope(c, req);
      // The reader's full check on every fact (G4, GET-1392): its own flag AND its record (the book, a
      // teammate's personal record), the memory rule and the quote rule. The same helper as the Profile.
      const topics = await readerRecordTopics(c, req, r.entity_id, scope);
      const shown = topics.filter(t => t.beliefs.length);
      return res.json({ record: { id: r.entity_id, name: scope.names.get(r.entity_id) ?? null }, topics: shown.slice(0, limit) });
    }

    const scope = await viewerScope(c, req);

    // One topic: by id, or by its name (case-insensitive).
    const topicArg = str(req.query.topic);
    if (topicArg) {
      let id = UUID.test(topicArg) ? topicArg : null;
      if (!id) {
        const { data } = await db.from('memory_topics').select('id, name').eq('workspace_id', ws).ilike('name', topicArg).limit(1);
        id = data?.[0]?.id ?? null;
      }
      const page = id ? await topicPage(db, ws, id, scope) : null;
      if (!page) return res.status(404).json({ error: 'topic_not_found' });
      const kinded = (p) => ({ ...p, from: p.from.map(f => ({ ...f, kind: scope.kinds.get(f.id) ?? null })) });
      page.points = page.points.map(kinded);
      page.only_you = (page.only_you ?? []).map(kinded);
      return res.json({ topic: page });
    }

    const topics = await topicList(db, ws, scope);
    const { data: heads } = await db.from('memory_topics').select('id, summary').eq('workspace_id', ws).in('id', topics.map(t => t.id).slice(0, 500));
    const headOf = new Map((heads ?? []).map(h => [h.id, h.summary ?? null]));
    // A stored headline and about are written from every point of the topic (G3): an agent reads them
    // only when its person sees every point, as the topic page does. Otherwise they are left out.
    const withHead = topics.map(({ complete, ...t }) => ({ ...t,
      headline: complete ? headOf.get(t.id)?.headline ?? null : null, about: complete ? headOf.get(t.id)?.about ?? null : null }));

    const q = str(req.query.q);
    const tag = str(req.query.tag);
    // Objections are a buyer's (GET-1386): a point counts when a prospect or customer said it, unless side=all.
    const side = str(req.query.side) === 'all' ? 'all' : 'buyers';
    let buyerPoints = null;
    const onlyFor = async (kind) => {
      if (kind !== 'objection' || side === 'all') return null;
      buyerPoints ??= await buyerObjectionPointIds(db, ws);
      return buyerPoints;
    };
    if (tag) {
      const tags = memoryTopics.normTags([tag]);
      if (!tags.length) return res.status(400).json({ error: 'unknown_tag', supported: memoryTopics.PULSE_TAGS.map(t => t.key) });
      const only = await onlyFor(tags[0]);
      const points = await searchPoints(db, ws, q ? searchWords(q) : [], scope, { limit: Math.max(limit, 50), topics: withHead, tags, only });
      return res.json({ tag: tags[0], ...(tags[0] === 'objection' ? { side } : {}), points });
    }
    if (!q) return res.json({ topics: withHead.slice(0, limit) });

    // Search: topics whose name, headline or about hold every word, and the points that do.
    const words = searchWords(q);
    const topicScore = (t) => wordScore([t.name, t.description, t.headline, t.about, t.group].join(' '), words);
    const hitTopics = withHead.map(t => ({ t, s: topicScore(t) })).filter(x => x.s >= enoughWords(words))
      .sort((a, b) => b.s - a.s).map(x => x.t);
    const points = await searchPoints(db, ws, words, scope, { limit, topics: withHead });
    // A word that names a kind ("objections", "pricing") also brings that kind's points (GET-1298).
    const kinds = memoryTopics.normTags(tagWords(q));
    if (kinds.length) {
      const seen = new Set(points.map(p => p.id));
      for (const k of kinds) for (const p of await searchPoints(db, ws, [], scope, { limit, topics: withHead, tags: [k], only: await onlyFor(k) })) if (!seen.has(p.id)) { seen.add(p.id); points.push(p); }
    }
    return res.json({ topics: hitTopics.slice(0, limit), points: points.slice(0, limit * 2) });
  } catch (err) {
    console.error('[GET /v2/pulse]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});
