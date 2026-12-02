// Passages of a conversation, and search over them (GET-1272).
//
// A call's notes and transcript are cut into passages of about PASSAGE_TARGET characters, never
// splitting a line, each keeping who spoke, its line range and its character offset (so the agent
// can read around a hit with conversations(ref, offset)). Each passage is full-text indexed and,
// when an embedding key is set, embedded. Search runs both, fuses them (reciprocal rank), and keeps
// the best passages per conversation.
//
// These are the words. A hit is returned only when the viewer may read that conversation (the Raw
// data rule) and its record is in their book; anything else is dropped without a trace: not even a
// count, since "a locked call matched your phrase" already says what was said.

import { embed, embedBatch } from '../embed.js';
import { readableSourceRefs, isMeetingRef } from '../privacy/messagePrivacy.mjs';
import { cardInBook, listConversations, conversationMeta, hiddenFromViewer } from './conversations.mjs';
import { memorySettings } from '../engineV2/file.mjs';

export const PASSAGE_TARGET = 800;
export const PASSAGE_MAX = 1400;
const LABEL = /^\s*([^:\n]{2,60}):\s/;
const must = (r) => { if (r?.error) throw new Error(r.error.message ?? String(r.error)); return r?.data; };

/**
 * Cut a text into passages: whole lines, about PASSAGE_TARGET characters, a very long line split on
 * its own. Each: { ordinal, speakers, line_from, line_to (1-based), char_offset, content }. Pure.
 */
export function passagesOf(text) {
  const src = String(text ?? '');
  if (!src.trim()) return [];
  const lines = src.split('\n');
  const out = [];
  let buf = [], from = 1, offset = 0, at = 0, speakers = new Set();
  const flush = (to) => {
    const raw = buf.join('\n');
    const content = raw.trim();
    if (content) {
      // The offset and first line point at the passage's first character, not at blank lines or
      // indentation the trim removed.
      const lead = raw.length - raw.trimStart().length;
      const skipped = (raw.slice(0, lead).match(/\n/g) ?? []).length;
      out.push({ ordinal: out.length, speakers: [...speakers], line_from: from + skipped, line_to: to, char_offset: offset + lead, content: content.replace(/\s+$/, '') });
    }
    buf = []; speakers = new Set();
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!buf.length) { from = i + 1; offset = at; }
    const who = LABEL.exec(line)?.[1]?.trim();
    if (line.length > PASSAGE_MAX) {
      // One long line: its own passages, cut at word boundaries.
      if (buf.length) { flush(i); from = i + 1; offset = at; }
      let rest = line, pos = at;
      while (rest.length) {
        let cut = rest.length > PASSAGE_TARGET ? rest.lastIndexOf(' ', PASSAGE_TARGET) : rest.length;
        if (cut <= 0) cut = Math.min(PASSAGE_TARGET, rest.length);
        if (who) speakers.add(who);
        buf = [rest.slice(0, cut)]; from = i + 1; offset = pos;
        flush(i + 1);
        pos += cut; rest = rest.slice(cut).replace(/^\s+/, (m) => { pos += m.length; return ''; });
      }
      at += line.length + 1;
      continue;
    }
    buf.push(line);
    if (who) speakers.add(who);
    at += line.length + 1;
    if (buf.join('\n').length >= PASSAGE_TARGET) flush(i + 1);
  }
  if (buf.length) flush(lines.length);
  return out;
}

/** Replace a conversation's passages with these, embedded when a key is set. Returns how many. */
export async function writeConversationPassages(supabase, workspaceId, ref, text) {
  const passages = passagesOf(text);
  const vectors = [];
  for (let i = 0; i < passages.length; i += 100) {
    const batch = await embedBatch(passages.slice(i, i + 100).map((p) => p.content)).catch(() => null);
    for (let j = 0; j < Math.min(100, passages.length - i); j++) vectors.push(batch?.[j] ?? null);
  }
  const rows = passages.map((p, i) => ({ ...p, embedding: vectors[i] ? `[${vectors[i].join(',')}]` : null }));
  // One transaction, one writer at a time per conversation (replace_conversation_passages).
  return must(await supabase.rpc('replace_conversation_passages', { p_workspace_id: workspaceId, p_ref: ref, p_rows: rows })) ?? 0;
}

/** How fast an older conversation gives way to a newer one: its weight halves every this many days. */
export const RECENCY_HALF_LIFE_DAYS = 30;
const RECENCY_FLOOR = 0.25;

/**
 * The weight of a conversation from its date: 1 today, halving every RECENCY_HALF_LIFE_DAYS, never
 * below RECENCY_FLOOR, so an old call that is clearly the answer still shows. Unknown date: the floor. Pure.
 */
export function recencyWeight(occurredAt, now = Date.now()) {
  const t = Date.parse(occurredAt ?? '');
  if (!Number.isFinite(t)) return RECENCY_FLOOR;
  const days = Math.max(0, (now - t) / 86_400_000);
  return RECENCY_FLOOR + (1 - RECENCY_FLOOR) * Math.pow(0.5, days / RECENCY_HALF_LIFE_DAYS);
}

/**
 * The query as each spelling the workspace knows: "Root pivot" also as "OpenNoose pivot" when a
 * transcript heard it so (name_corrections). Case-insensitive, whole words. The original first. Pure.
 */
export function querySpellings(query, corrections = []) {
  const out = [query];
  for (const c of corrections) {
    if (!c?.heard || !c?.means) continue;
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const has = new RegExp(`\\b${esc(c.means)}\\b`, 'i');
    const all = new RegExp(`\\b${esc(c.means)}\\b`, 'gi');
    for (const q of [...out]) if (has.test(q)) out.push(q.replace(all, c.heard));
  }
  return [...new Set(out)].slice(0, 6);
}

/** Reciprocal-rank fusion of ranked lists of passages (by id). Pure. */
export function fusePassages(lists, k = 60) {
  const score = new Map(), row = new Map();
  for (const list of lists) {
    (list ?? []).forEach((p, rank) => {
      score.set(p.id, (score.get(p.id) ?? 0) + 1 / (k + rank + 1));
      if (!row.has(p.id)) row.set(p.id, p);
    });
  }
  return [...row.values()].map((p) => ({ ...p, score: score.get(p.id) })).sort((a, b) => b.score - a.score);
}

/** How many conversations card filters may name for one search. */
const REFS_MAX = 400;
const CARD_FILTERS = ['account', 'person', 'tags', 'kind', 'call_type', 'relationship', 'tool', 'since', 'until'];

/**
 * Passages matching `query`, best first, at most `perConversation` from each conversation, only from
 * conversations the viewer may read and whose records are in their book. Card filters narrow it.
 */
export async function searchConversationPassages(supabase, workspaceId, query, filters = {}, { viewer, inBook = () => true } = {}) {
  const q = String(query ?? '').trim();
  if (!q) return { passages: [] };
  const limit = Math.min(Math.max(Number(filters.limit) || 10, 1), 30);
  const perConversation = Math.min(Math.max(Number(filters.per_conversation) || 2, 1), 5);

  // Card filters first: they name the conversations to search, already judged for this viewer.
  let refs = null;
  if (CARD_FILTERS.some((k) => filters[k] != null && filters[k] !== '' && !(Array.isArray(filters[k]) && !filters[k].length))) {
    refs = [];
    for (let offset = 0; offset < REFS_MAX; offset += 50) {
      const page = await listConversations(supabase, workspaceId, { ...filters, limit: 50, offset }, { viewer, inBook });
      refs.push(...page.conversations.filter((c) => !c.words_private).map((c) => c.ref));
      if (!page.has_more) break;
    }
    if (!refs.length) return { passages: [] };
  }

  const vector = await embed(q).catch(() => null);
  const corrections = must(await supabase.from('name_corrections').select('heard, means').eq('workspace_id', workspaceId).limit(500)) ?? [];
  const spellings = querySpellings(q, corrections);
  const recency = filters.recency !== false && filters.recency !== 'false';
  // The searches rank across the workspace before permissions are known, so when too few of the
  // top hits are this viewer's to read, look deeper rather than answer "nothing".
  let out = [];
  let semanticOk = !!vector;
  // Search by meaning is a bonus: a vector index that is still loading (the first query after a
  // restart takes seconds) must not fail the search. Words carry it; the answer says so. Permissions
  // are unaffected: whatever comes back is judged the same way.
  const soft = (p) => p.catch((err) => { semanticOk = false; console.warn(`[passageSearch] by meaning skipped: ${err.message}`); return []; });
  for (const depth of SEARCH_DEPTHS) {
    const rpc = (name, args) => supabase.rpc(name, { p_workspace_id: workspaceId, p_refs: refs, p_limit: depth, ...args }).then(must);
    const [ftsLists, sem, cardFts, cardSem] = await Promise.all([
      Promise.all(spellings.map((sp) => rpc('search_conversation_passages_fts', { p_query: sp }))),
      vector && semanticOk ? soft(rpc('search_conversation_passages', { p_embedding: vector })) : [],
      Promise.all(spellings.map((sp) => rpc('search_conversation_cards_fts', { p_query: sp }))),
      vector && semanticOk ? soft(rpc('search_conversation_cards', { p_embedding: vector })) : [],
    ]);
    // A card that matches stands in as its summary: one more ranked list to fuse.
    const asCard = (rows) => (rows ?? []).map((r) => ({ id: `card:${r.ref}`, ref: r.ref, card: true }));
    const fused = fusePassages([...ftsLists.map((l) => l ?? []), sem ?? [], ...cardFts.map(asCard), asCard(cardSem)]);
    out = await judged(supabase, workspaceId, fused, { viewer, inBook, limit, perConversation, recency });
    const exhausted = [...ftsLists, sem].every((l) => (l ?? []).length < depth);
    if (out.length >= limit || exhausted) break;
  }
  return { passages: out, semantic: semanticOk, recency };
}

const SEARCH_DEPTHS = [40, 200, 1000];

/** The fused hits this viewer may read, best first, capped per conversation. */
async function judged(supabase, workspaceId, fused, { viewer, inBook, limit, perConversation, recency = true }) {
  if (!fused.length) return [];

  // Who may read each conversation the hits come from.
  const hitRefs = [...new Set(fused.map((p) => p.ref))];
  const cards = must(await supabase.from('conversations').select('ref, title, occurred_at, participants, account_id, owner_user_id, summary, call_type, relationship, memory_visibility')
    .eq('workspace_id', workspaceId).in('ref', hitRefs)) ?? [];
  const cardOf = new Map(cards.map((c) => [c.ref, c]));
  const noCard = hitRefs.filter((r) => !cardOf.has(r));
  const noteEntities = new Map();
  if (noCard.length) {
    const docs = must(await supabase.from('claims').select('entity_id, ref:value->metadata->>source_ref').eq('workspace_id', workspaceId)
      .gte('property', 'note.').lt('property', 'note/').is('invalid_at', null).in('value->metadata->>source_ref', noCard)) ?? [];
    for (const d of docs) noteEntities.set(d.ref, [...(noteEntities.get(d.ref) ?? []), d.entity_id]);
  }
  const readable = await readableSourceRefs(supabase, workspaceId, hitRefs, viewer, {
    entityOf: (ref) => cardOf.get(ref)?.account_id ?? null, ownerOf: (ref) => cardOf.get(ref)?.owner_user_id ?? null,
  });
  // Another member's partner or private call is never a hit, even on an account opened to the
  // viewer (GET-1434).
  const metas = viewer?.userId ? await conversationMeta(supabase, workspaceId, hitRefs) : new Map();
  const settings = viewer?.userId ? await memorySettings(supabase, workspaceId) : {};
  const allowed = new Set(hitRefs.filter((ref) => {
    if (!isMeetingRef(ref) || !readable.has(ref)) return false;           // calls only, and only words they may read
    if (hiddenFromViewer(cardOf.get(ref) ?? {}, metas.get(ref) ?? null, viewer, settings)) return false;
    const card = cardOf.get(ref);
    if (card) return cardInBook(card, inBook) !== false;
    return (noteEntities.get(ref) ?? []).every((id) => !id || inBook(id));
  }));

  // Newer conversations count for more: "where are we now" is answered by the latest discussion.
  const ranked = recency
    ? fused.map((p) => ({ ...p, score: p.score * recencyWeight(cardOf.get(p.ref)?.occurred_at) })).sort((a, b) => b.score - a.score)
    : fused;
  const taken = new Map();
  const out = [];
  for (const p of ranked) {
    if (!allowed.has(p.ref)) continue;
    if (p.card && !cardOf.get(p.ref)?.summary) continue;
    const n = taken.get(p.ref) ?? 0;
    if (n >= perConversation) continue;
    taken.set(p.ref, n + 1);
    const card = cardOf.get(p.ref);
    out.push(p.card
      ? { ref: p.ref, title: card?.title ?? null, occurred_at: card?.occurred_at ?? null, kind: 'summary', passage: card.summary }
      : { ref: p.ref, title: card?.title ?? null, occurred_at: card?.occurred_at ?? null, kind: 'passage',
          speakers: p.speakers ?? [], line_from: p.line_from, line_to: p.line_to, offset: p.char_offset, passage: p.content });
    if (out.length >= limit) break;
  }
  return out;
}
