// The conversation card (GET-1270): one record per call, email thread or Slack conversation.
//
// A call used to be spread over one observation and one notes document per attendee plus an
// engine_v2_runs row, so an agent had nothing it could list, filter and then open. The card is that
// record: who was on it, the account, what kind of call, our own short summary, its facets and
// topics, and whether it was read. It is derived from engine v2's read and rebuilt by re-reading.
//
// TAGS, in three layers:
//   1. facets: fixed, from the read's structure (section:pains, signal:objection, call:<type>).
//      Exact, for filters. Names the call mentions are kept as said in `mentions`; one is shown as
//      competitor:<Name> only when the workspace tracks it as a competitor (decided when read).
//   2. topics: whatever the reader named a fact ("Quarter-end close"), normalised. Each lands in the
//      workspace vocabulary (conversation_tags) as a candidate, and is promoted once it recurs in
//      PROMOTE_AT conversations (or a person approves it). An alias folds a near-duplicate onto an
//      existing tag. Topics are stored as written and resolved when read, so promoting a tag never
//      rewrites old cards.
//   3. everything else: passage search over the words (GET-1272).
//
// The summary is what was said, so it follows the Raw data setting wherever it is served (GET-1269).

/** A topic is promoted to an active tag once it has come up in this many conversations. */
export const PROMOTE_AT = 3;

import { nameKey } from '../context/selfPages.mjs';
import { embed } from '../embed.js';

const TAG_MAX = 40;
const MENTION_KINDS = new Set(['competitor', 'company', 'product', 'tool']);
const SUMMARY_MAX = 600;
const CALL_TOOLS = new Set(['fireflies', 'fathom', 'granola', 'wispr', 'fellow', 'recall', 'gong', 'zoom', 'google_meet', 'meeting', 'call']);

/** 'Quarter-end  Close!' → 'quarter-end-close'. Null for nothing. Pure. */
export function normalizeTag(input) {
  if (input == null) return null;
  const t = String(input).toLowerCase()
    .normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, TAG_MAX).replace(/-+$/, '');
  return t || null;
}

const toolOf = (ref) => /^source:\/\/([a-z0-9_-]+)\//i.exec(String(ref ?? ''))?.[1]?.toLowerCase() ?? null;
const kindOf = (tool) => (tool === 'gmail' || tool === 'outlook' ? 'email_thread' : tool && tool.startsWith('slack') ? 'slack' : 'call');
// "(i32)", "(L84)", "(i7, L12)": the reader's pointers into its own output, not prose.
const withoutRefs = (s) => String(s ?? '').replace(/\s*\((?:[iLo]\d+(?:\.\d+)?(?:,\s*)?)+\)/g, '').replace(/\s+/g, ' ').trim();
const sentence = (s) => { const t = withoutRefs(s).replace(/[.\s]+$/, ''); return t ? `${t}.` : ''; };

/** The fixed facets of a read, sorted. Pure. */
export function facetsOf(output) {
  const o = output && typeof output === 'object' ? output : {};
  const out = new Set();
  const type = normalizeTag(o.frame?.type);
  if (type) out.add(`call:${type}`);
  for (const it of Array.isArray(o.items) ? o.items : []) {
    const section = normalizeTag(it?.section);
    if (section) out.add(`section:${section}`);
    const signal = normalizeTag(it?.signal?.type);
    if (signal) out.add(`signal:${signal}`);
  }
  return [...out].sort();
}

/**
 * The companies, competitors, products and tools a call mentions, as said ("GrokBot", not
 * "grokbot"), with a comparable key. Whether one is a competitor is the workspace's call, not the
 * reader's: see trackedCompetitors. Pure.
 */
export function mentionsOf(output) {
  const out = new Map();
  for (const d of Array.isArray(output?.frame?.discussed) ? output.frame.discussed : []) {
    const name = typeof d?.name === 'string' ? d.name.trim() : '';
    const key = name ? nameKey(name) : '';
    if (!key || !MENTION_KINDS.has(d?.what) || out.has(key)) continue;
    out.set(key, { name, key, what: d.what });
  }
  return [...out.values()];
}

/** The topics the reader named, normalised, unique, sorted. Pure. */
export function topicsOf(output) {
  const items = Array.isArray(output?.items) ? output.items : [];
  return [...new Set(items.map((it) => normalizeTag(it?.tag)).filter(Boolean))].sort();
}

/** Ours: what the call was about, then the agreed next step. Null when the read says neither. Pure. */
export function cardSummary(output) {
  const about = sentence(output?.frame?.about);
  const next = output?.call?.next_step?.what ? sentence(output.call.next_step.what) : '';
  const s = [about, next ? `Next: ${next}` : ''].filter(Boolean).join(' ').trim();
  return s ? s.slice(0, SUMMARY_MAX) : null;
}

/** A topic as the vocabulary files it: itself, or the tag it is an alias of. Pure. */
export function resolveTopic(topic, vocab = []) {
  for (const v of vocab) {
    if (v.tag === topic) return v.tag;
    if (Array.isArray(v.aliases) && v.aliases.includes(topic)) return v.tag;
  }
  return topic;
}

const GENERIC_SPEAKER_LABEL = /^speaker\s*\d*$/i;

/** The card for one engine v2 read: { ref, title, occurredAt, ownerUserId, output }. Pure. */
export function cardFromRun({ ref, title = null, occurredAt = null, ownerUserId = null, output }) {
  const tool = toolOf(ref) ?? 'call';
  const roster = Array.isArray(output?.roster) ? output.roster : [];
  // Drop unresolved generic diarizer ghost labels ("Speaker 3", "Speaker 4") when real speakers
  // were already identified on the call so cards never list fake external participants.
  const identified = roster.filter((p) => p && (p.id || (p.name && !(p.side === 'unknown' && GENERIC_SPEAKER_LABEL.test(String(p.name).trim())))));
  const chosen = identified.length ? identified : roster.filter((p) => p && (p.id || p.name));
  const participants = chosen
    .map((p) => ({ entity_id: p.id ?? null, name: p.name ?? null, side: p.side === 'us' ? 'us' : 'them' }));
  const account = roster.find((p) => p?.side !== 'us' && p?.company_id)?.company_id ?? null;
  const next = output?.call?.next_step?.what ? sentence(output.call.next_step.what) : null;
  return {
    ref, tool, kind: kindOf(tool), title: title ? String(title).trim() || null : null, occurred_at: occurredAt,
    participants, account_id: account,
    call_type: output?.frame?.type ?? null,
    relationship: typeof output?.relationship === 'string' ? output.relationship : null,
    summary: cardSummary(output), next_step: next,
    facets: facetsOf(output), topics: topicsOf(output), mentions: mentionsOf(output),
    read_status: 'read', read_error: null, owner_user_id: ownerUserId,
  };
}

const must = (r) => { if (r?.error) throw new Error(r.error.message ?? String(r.error)); return r?.data; };

/**
 * Write (or rewrite) the card for an engine v2 read, and count its topics in the vocabulary: once
 * per conversation, so a re-read never counts twice. Returns the card as written.
 */
export async function writeConversationCard(supabase, workspaceId, run) {
  return saveConversationCard(supabase, workspaceId, cardFromRun(run));
}

/**
 * Write (or rewrite) a card already built, and count its new topics in the vocabulary. The call
 * read above and the email and Slack read (threadCards.mjs) both file through here.
 */
export async function saveConversationCard(supabase, workspaceId, card) {
  const now = new Date().toISOString();
  const [prev, vocab] = await Promise.all([
    supabase.from('conversations').select('topics').eq('workspace_id', workspaceId).eq('ref', card.ref).maybeSingle().then(must),
    supabase.from('conversation_tags').select('tag, status, aliases, conversations, origin').eq('workspace_id', workspaceId).then(must),
  ]);
  const vocabList = vocab ?? [];
  // The topics this conversation already carried, taken before the write below changes the row.
  const had = new Set(prev?.topics ?? []);
  const retired = new Set(vocabList.filter((v) => v.status === 'retired').map((v) => v.tag));
  const topics = [...new Set(card.topics.map((t) => resolveTopic(t, vocabList)))].filter((t) => !retired.has(t)).sort();
  // The summary by meaning, so search finds a call whose summary is about the question (GET-1272).
  const vector = card.summary ? await embed(`${card.title ?? ''}\n${card.summary}`).catch(() => null) : null;
  must(await supabase.from('conversations').upsert({
    workspace_id: workspaceId, ...card, topics, read_at: now, updated_at: now,
    ...(vector ? { summary_embedding: `[${vector.join(',')}]` } : {}),
  }, { onConflict: 'workspace_id,ref' }));

  // Count only topics this conversation did not already carry.
  const byTag = new Map(vocabList.map((v) => [v.tag, v]));
  const rows = topics.filter((t) => !had.has(t)).map((t) => {
    const v = byTag.get(t);
    const n = (v?.conversations ?? 0) + 1;
    const status = v?.status === 'active' || n >= PROMOTE_AT ? 'active' : 'candidate';
    return { workspace_id: workspaceId, tag: t, status, aliases: v?.aliases ?? [], conversations: n, origin: v?.origin ?? 'reader', updated_at: now };
  });
  if (rows.length) must(await supabase.from('conversation_tags').upsert(rows, { onConflict: 'workspace_id,tag' }));
  return { ...card, topics };
}

/**
 * A read that failed (out of credits, a provider down): the card says so, so the call is listed
 * and can be read again. What an earlier good read wrote is kept.
 */
export async function markConversationFailed(supabase, workspaceId, { ref, title = null, occurredAt = null, ownerUserId = null, error = null }) {
  const tool = toolOf(ref) ?? 'call';
  const now = new Date().toISOString();
  const prev = must(await supabase.from('conversations').select('ref, tool, kind').eq('workspace_id', workspaceId).eq('ref', ref).maybeSingle());
  const status = { read_status: 'failed', read_error: error ? String(error).slice(0, 300) : null, updated_at: now };
  const row = prev
    ? { workspace_id: workspaceId, ref, tool: prev.tool ?? tool, kind: prev.kind ?? kindOf(prev.tool ?? tool), ...status }
    : { workspace_id: workspaceId, ref, tool, kind: kindOf(tool), title: title ? String(title).trim() || null : null,
        occurred_at: occurredAt, owner_user_id: ownerUserId, ...status };
  must(await supabase.from('conversations').upsert(row, { onConflict: 'workspace_id,ref' }));
}

/** 'gmail' → 'email_thread', 'slack' → 'slack', anything else → 'call'. Pure. */
export const kindOfTool = kindOf;

export const isCallTool = (tool) => CALL_TOOLS.has(String(tool ?? '').toLowerCase());
