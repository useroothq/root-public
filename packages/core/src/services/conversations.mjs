// What an agent reads of conversations (GET-1271): the cards (GET-1270), filtered, and then the
// exact words of one, by ref. The ladder: context → conversations (cards) → one source's words.
//
// Every step goes through the Permissions settings before anything is returned:
//   - Accounts / Personal records: a card lists only when the viewer's book holds its account or
//     someone on the other side (an admin's book is every account but others' personal records).
//     A call with nobody on the other side (a team call) lists only for who may read its words.
//   - Raw data: a card's summary and next step are what was said, so they follow the call; a call's
//     transcript and an email's bodies are returned only to who may read them (GET-1269 helpers).
// A lookup that fails throws: the route answers an error, never a guess.

import { readableSourceRefs, canReadMessage, isPrivateMessageType, isMeetingRef } from '../privacy/messagePrivacy.mjs';
import { resolveTopic, normalizeTag } from './conversationCard.mjs';
import { COMPETITOR_FOLDER, nameKey, isNotCompetitor } from '../context/selfPages.mjs';
import { cardClass, openToWorkspace } from '../privacy/memoryVisibility.mjs';
import { memorySettings } from '../engineV2/file.mjs';

/** The competitors a workspace tracks (Intelligence → Competitors, not marked "not a competitor"), by key. */
export async function trackedCompetitors(supabase, workspaceId) {
  const files = must(await supabase.from('workspace_context_files').select('title, body')
    .eq('workspace_id', workspaceId).eq('folder', COMPETITOR_FOLDER).limit(500)) ?? [];
  return new Set(files.filter((f) => f.title && !isNotCompetitor(f.body)).map((f) => nameKey(f.title)).filter(Boolean));
}

const must = (r) => { if (r?.error) throw new Error(r.error.message ?? String(r.error)); return r?.data; };
const toolOf = (ref) => /^source:\/\/([a-z0-9_-]+)\//i.exec(String(ref ?? ''))?.[1]?.toLowerCase() ?? null;

export const CONVERSATIONS_MAX = 50;

// The relationship filter (GET-1434) reads the conversation's class, the one memory visibility uses
// (privacy/memoryVisibility.mjs): business (a sale or customer call), partner, or private (internal,
// personal, network, everything else). A value names a class and, for the narrow ones, what the
// conversation itself shows; a conversation whose relationship nobody knows never matches one.
const RELATIONSHIP_FILTERS = {
  business: { cls: 'business' },
  buyer: { cls: 'business' },
  prospect: { cls: 'business', is: (c) => c.call_type === 'sale' || c.relationship === 'prospect' },
  customer: { cls: 'business', is: (c) => c.call_type === 'customer' || c.relationship === 'customer' },
  partner: { cls: 'partner' },
  internal: { cls: 'private', is: (c) => c.call_type === 'internal' || c.relationship === 'teammate' },
  teammate: { cls: 'private', is: (c) => c.call_type === 'internal' || c.relationship === 'teammate' },
  personal: { cls: 'private', is: (c) => c.call_type === 'personal' || c.relationship === 'friend' },
  network: { cls: 'private', is: (c) => c.relationship === 'network' || c.relationship === 'friend' },
};
export const RELATIONSHIP_VALUES = Object.keys(RELATIONSHIP_FILTERS);

// cardClass lives with the rest of the class rule (privacy/memoryVisibility.mjs), so the raw-word
// readers in messagePrivacy.mjs use the same one (GET-1435). Re-exported here for its callers.
export { cardClass };

/** Does this card match `relationship`? Unknown never matches a value. Pure. */
export function matchesRelationship(card, relationship, meta = null) {
  const want = String(relationship ?? '').trim().toLowerCase();
  if (!want) return true;
  const rule = RELATIONSHIP_FILTERS[want];
  if (!rule) return card?.relationship != null && card.relationship === want;
  if (cardClass(card, meta) !== rule.cls) return false;
  return rule.is ? rule.is(card) : true;
}

/**
 * Is this conversation kept from this viewer altogether? A partner or private conversation is its
 * owner's and its attendees' (the 2026-11-17 model): anyone else, a workspace key or an admin
 * included, does not learn it happened. A business one, a partner one where the workspace counts
 * partner calls as business, or one its owner chose to share, follows the usual rules. Pure.
 */
export function hiddenFromViewer(card, meta, viewer, { partnerIsBusiness = false } = {}) {
  if (!viewer || !viewer.userId) return false;                       // a system job
  if (openToWorkspace(card, meta, { partnerIsBusiness })) return false;
  const owner = meta?.owner_user_id ?? card?.owner_user_id ?? null;
  if (owner && owner === viewer.userId) return false;
  const emails = viewer.emails instanceof Set ? viewer.emails : new Set(viewer.emails ?? []);
  const was = (v) => typeof v === 'string' && emails.has(v.trim().toLowerCase());
  if (was(meta?.host_email) || (Array.isArray(meta?.attendee_emails) && meta.attendee_emails.some(was))) return false;
  return true;
}

/**
 * The access metadata each call's notes carry (its class, owner, host, attendees), by ref. Matches
 * claims_note_source_ref_idx. A failed lookup throws.
 */
export async function conversationMeta(supabase, workspaceId, refs) {
  const out = new Map();
  const list = [...new Set((refs ?? []).filter(Boolean))];
  for (let i = 0; i < list.length; i += 100) {
    const rows = must(await supabase.from('claims').select('value').eq('workspace_id', workspaceId)
      .gte('property', 'note.').lt('property', 'note/').is('invalid_at', null)
      .in('value->metadata->>source_ref', list.slice(i, i + 100))) ?? [];
    for (const r of rows) {
      const m = r?.value?.metadata;
      if (!m || !m.source_ref || !['meeting_notes', 'transcript'].includes(m.doc_type)) continue;
      const prev = out.get(m.source_ref) ?? { conversation_class: null, owner_user_id: null, host_email: null, attendee_emails: [] };
      out.set(m.source_ref, {
        conversation_class: prev.conversation_class ?? m.conversation_class ?? null,
        owner_user_id: prev.owner_user_id ?? m.owner_user_id ?? null,
        host_email: prev.host_email ?? m.host_email ?? null,
        attendee_emails: [...new Set([...prev.attendee_emails, ...(Array.isArray(m.attendee_emails) ? m.attendee_emails : [])])],
      });
    }
  }
  return out;
}
export const SOURCE_PAGE = 20000;

/** May this book (null = every account; a Set or ExceptSet) list this card? Pure. */
export function cardInBook(card, inBook) {
  const outside = (Array.isArray(card?.participants) ? card.participants : []).filter((p) => p?.side !== 'us' && p?.entity_id).map((p) => p.entity_id);
  if (card?.account_id && !inBook(card.account_id)) return false;   // a personal or out-of-book account
  if (outside.some((id) => !inBook(id))) return false;              // someone's personal record is on it
  if (card?.account_id || outside.length) return true;
  return null;                                                       // nobody outside: decided by the words
}

/** A card as the viewer gets it. `wordsReadable` false strips what was said. Pure. */
export function shapeCard(card, { wordsReadable, active, vocab = [], competitors = new Set() }) {
  // A topic written before it became an alias shows as the tag it now folds into.
  const topics = [...new Set((card.topics ?? []).map((t) => resolveTopic(t, vocab)))].filter((t) => active.has(t));
  const mentions = Array.isArray(card.mentions) ? card.mentions : [];
  // A competitor tag only for a competitor the workspace tracks, under the name as said.
  const competitorTags = mentions.filter((m) => m?.key && competitors.has(m.key)).map((m) => `competitor:${m.name}`);
  return {
    // An email's title is its subject, which is what it said (GET-244): only for who may read it.
    ref: card.ref, kind: card.kind, tool: card.tool, title: card.kind === 'email_thread' && !wordsReadable ? null : card.title, occurred_at: card.occurred_at,
    participants: card.participants ?? [], account_id: card.account_id ?? null,
    call_type: card.call_type ?? null, relationship: card.relationship ?? null,
    summary: wordsReadable ? card.summary ?? null : null,
    next_step: wordsReadable ? card.next_step ?? null : null,
    ...(wordsReadable ? {} : { words_private: true }),
    tags: [...topics, ...competitorTags, ...(card.facets ?? []).filter((f) => !f.startsWith('competitor:'))],
    mentioned: mentions.map((m) => m.name).filter(Boolean),
    read_status: card.read_status,
  };
}

/**
 * Conversation cards for a viewer, newest first.
 * filters: { account, person, tags[], kind, call_type, relationship, tool, since, until, limit, offset }
 * access:  { viewer, inBook(id) → bool }
 */
export async function listConversations(supabase, workspaceId, filters = {}, { viewer, inBook = () => true } = {}) {
  const limit = Math.min(Math.max(Number(filters.limit) || 20, 1), CONVERSATIONS_MAX);
  const offset = Math.max(Number(filters.offset) || 0, 0);
  const vocab = must(await supabase.from('conversation_tags').select('tag, status, aliases').eq('workspace_id', workspaceId).neq('status', 'candidate').limit(5000)) ?? [];
  const active = new Set(vocab.filter((v) => v.status === 'active').map((v) => v.tag));

  const tags = (Array.isArray(filters.tags) ? filters.tags : filters.tags ? [filters.tags] : []).map(String).filter(Boolean);
  const relationship = String(filters.relationship ?? '').trim().toLowerCase() || null;
  const settings = await memorySettings(supabase, workspaceId);
  const competitors = await trackedCompetitors(supabase, workspaceId);
  // competitor:<name> is decided by the workspace's list and the card's mentions, after the query.
  const wantCompetitors = new Set(tags.filter((t) => /^competitor:/i.test(t)).map((t) => nameKey(t.slice(t.indexOf(':') + 1))).filter(Boolean));
  const facetTags = tags.filter((t) => t.includes(':') && !/^competitor:/i.test(t)).map((t) => { const [k, ...v] = t.split(':'); return `${normalizeTag(k)}:${normalizeTag(v.join(':'))}`; });
  // A tag matches its own name and every alias, so a card written under a word that later became an alias still matches.
  const topicTags = [...new Set(tags.filter((t) => !t.includes(':')).map((t) => resolveTopic(normalizeTag(t), vocab)).filter(Boolean)
    .flatMap((t) => [t, ...(vocab.find((v) => v.tag === t)?.aliases ?? [])]))];

  const query = () => {
    let q = supabase.from('conversations').select('ref, kind, tool, title, occurred_at, participants, account_id, call_type, relationship, summary, next_step, facets, topics, mentions, read_status, owner_user_id, memory_visibility')
      .eq('workspace_id', workspaceId);
    if (filters.account) q = q.eq('account_id', filters.account);
    // jsonb containment takes JSON text (postgrest-js would stringify an object array as [object Object]).
    if (filters.person) q = q.contains('participants', JSON.stringify([{ entity_id: filters.person }]));
    if (filters.kind) q = q.eq('kind', filters.kind);
    if (filters.call_type) q = q.eq('call_type', filters.call_type);
    // A relationship we know is judged by the conversation's class, after the query (GET-1434); any
    // other value is the card's own word, and a card without one never matches it.
    if (relationship && !RELATIONSHIP_FILTERS[relationship]) q = q.eq('relationship', relationship);
    if (filters.tool) q = q.eq('tool', filters.tool);
    if (filters.since) q = q.gte('occurred_at', filters.since);
    if (filters.until) q = q.lte('occurred_at', filters.until);
    if (topicTags.length) q = q.overlaps('topics', topicTags);
    if (facetTags.length) q = q.overlaps('facets', facetTags);
    return q.order('occurred_at', { ascending: false, nullsFirst: false }).order('ref', { ascending: true });
  };

  // The book and the words are judged here, after the query: page through until there are enough
  // visible cards (one past the window, for has_more) or the table runs out.
  const want = offset + limit + 1;
  const visible = [];
  const CHUNK = 200;
  for (let from = 0; visible.length < want; from += CHUNK) {
    const rows = must(await query().range(from, from + CHUNK - 1)) ?? [];
    const byRef = new Map(rows.map((r) => [r.ref, r]));
    const metas = await conversationMeta(supabase, workspaceId, rows.map((r) => r.ref));
    const readable = await readableSourceRefs(supabase, workspaceId, rows.map((r) => r.ref), viewer, {
      entityOf: (ref) => byRef.get(ref)?.account_id ?? null, ownerOf: (ref) => byRef.get(ref)?.owner_user_id ?? null,
    });
    for (const r of rows) {
      const meta = metas.get(r.ref) ?? null;
      // Another member's partner or private conversation: not even that it happened (GET-1434). An
      // email thread is never hidden from who may read its messages, its mailbox owner first: a thread
      // filed and not read yet has no class, and unknown is private (GET-1746).
      if (!(r.kind === 'email_thread' && readable.has(r.ref)) && hiddenFromViewer(r, meta, viewer, settings)) continue;
      if (relationship && !matchesRelationship(r, relationship, meta)) continue;
      // A call from a tool we do not know as a call tool is closed, never shared.
      const words = readable.has(r.ref) && (r.kind !== 'call' || isMeetingRef(r.ref));
      const book = cardInBook(r, inBook);
      if (book === false || (book === null && !words)) continue;
      if (wantCompetitors.size && !(r.mentions ?? []).some((m) => wantCompetitors.has(m?.key) && competitors.has(m.key))) continue;
      visible.push(shapeCard(r, { wordsReadable: words, active, vocab, competitors }));
    }
    if (rows.length < CHUNK) break;
  }
  return { conversations: visible.slice(offset, offset + limit), has_more: visible.length > offset + limit };
}

/** Lines around each occurrence of `find`, at most 8 passages. Pure. */
export function passagesAround(text, find, { around = 2, max = 8 } = {}) {
  const needle = String(find ?? '').trim().toLowerCase();
  if (!needle) return [];
  const lines = String(text ?? '').split('\n');
  const out = [];
  let last = -1;
  for (let i = 0; i < lines.length && out.length < max; i++) {
    if (i <= last || !lines[i].toLowerCase().includes(needle)) continue;
    const from = Math.max(0, i - around), to = Math.min(lines.length, i + around + 1);
    out.push(lines.slice(from, to).join('\n'));
    last = to - 1;
  }
  return out;
}

const page = (text, offset, limit) => {
  const start = Math.max(Number(offset) || 0, 0);
  const size = Math.min(Math.max(Number(limit) || SOURCE_PAGE, 1000), SOURCE_PAGE * 2);
  const content = text.slice(start, start + size);
  return { content, offset: start, total_chars: text.length, ...(start + size < text.length ? { next_offset: start + size } : {}) };
};

/**
 * One source's words, by ref: a call's transcript (or notes), an email thread's messages.
 * options: { viewer, inBook, find, offset, limit }. Returns { ref, kind, locked?, unsupported?, … }.
 */
export async function readConversationSource(supabase, workspaceId, ref, { viewer, inBook = () => true, find = null, offset = 0, limit = SOURCE_PAGE } = {}) {
  const tool = toolOf(ref);
  if (!tool) return { ref, error: 'bad_ref' };
  const card = must(await supabase.from('conversations').select('ref, title, occurred_at, participants, account_id, owner_user_id, call_type, relationship, memory_visibility')
    .eq('workspace_id', workspaceId).eq('ref', ref).maybeSingle());
  if (card && cardInBook(card, inBook) === false) return { ref, not_found: true };
  // Another member's partner or private call is not found, whatever the account it sits on (GET-1434).
  const hidden = Boolean(card && viewer?.userId && hiddenFromViewer(card, (await conversationMeta(supabase, workspaceId, [ref])).get(ref) ?? null, viewer, await memorySettings(supabase, workspaceId)));
  // An email thread is judged message by message below, as before it had a card (GET-1746).
  if (hidden && card.kind !== 'email_thread') return { ref, not_found: true };

  if (tool === 'gmail' || tool === 'outlook') {
    const threadId = ref.split('/').slice(3).join('/');
    // A thread grouped by subject (no thread id) has no single key to load by yet.
    if (threadId.startsWith('subj-')) return { ref, unsupported: true };
    const rows = must(await supabase.from('observations')
      .select('id, entity_id, property, observed_at, owner_user_id, raw')
      .eq('workspace_id', workspaceId).in('property', ['interaction.email_sent', 'interaction.email_received'])
      .eq('raw->>thread_id', threadId).order('observed_at', { ascending: true }).limit(200)) ?? [];
    if (!rows.length) return { ref, not_found: true };
    if (rows.some((r) => r.entity_id && !inBook(r.entity_id))) return { ref, not_found: true };
    const mine = rows.filter((r) => isPrivateMessageType(r.property) && canReadMessage(r, viewer));
    if (!mine.length) return hidden ? { ref, not_found: true } : { ref, kind: 'email_thread', locked: true, messages_total: rows.length };
    const messages = mine.map((r) => ({
      at: r.observed_at, from: r.raw?.from ?? r.raw?.participants?.from ?? null, to: r.raw?.to ?? r.raw?.participants?.to ?? null,
      subject: r.raw?.subject ?? null, body: String(r.raw?.text ?? r.raw?.body_text ?? '').slice(0, SOURCE_PAGE),
    }));
    const text = messages.map((m) => `[${m.at}] ${m.from ?? ''}: ${m.body}`).join('\n\n');
    return { ref, kind: 'email_thread', messages_total: rows.length, messages_hidden: rows.length - mine.length,
      ...(find ? { find, passages: passagesAround(text, find) } : { messages }) };
  }

  // Only a tool we know as a call tool is read as a call: anything else is closed (GET-1271 review).
  if (tool.startsWith('slack') || tool === 'linkedin' || !isMeetingRef(ref)) return { ref, unsupported: true };

  // A call: its notes documents, the transcript first.
  const readable = await readableSourceRefs(supabase, workspaceId, [ref], viewer, {
    entityOf: () => card?.account_id ?? null, ownerOf: () => card?.owner_user_id ?? null,
  });
  const docs = must(await supabase.from('claims').select('entity_id, value').eq('workspace_id', workspaceId)
    .gte('property', 'note.').lt('property', 'note/').is('invalid_at', null)
    .eq('value->metadata->>source_ref', ref).in('value->metadata->>doc_type', ['transcript', 'meeting_notes']).limit(10)) ?? [];
  if (!docs.length && !card) return { ref, not_found: true };
  // Without a card, the notes say whose record the call is on, and whose call it is.
  if (!card && docs.some((d) => d.entity_id && !inBook(d.entity_id))) return { ref, not_found: true };
  if (!card && viewer?.userId && hiddenFromViewer({}, (await conversationMeta(supabase, workspaceId, [ref])).get(ref) ?? null, viewer, await memorySettings(supabase, workspaceId))) return { ref, not_found: true };
  if (!readable.has(ref)) return { ref, kind: 'call', title: card?.title ?? null, occurred_at: card?.occurred_at ?? null, locked: true };
  const doc = docs.map((d) => d.value).sort((a, b) => (b?.metadata?.doc_type === 'transcript') - (a?.metadata?.doc_type === 'transcript')
    || String(b?.content ?? '').length - String(a?.content ?? '').length)[0];
  const text = String(doc?.content ?? '');
  const base = { ref, kind: 'call', title: card?.title ?? doc?.metadata?.title ?? null, occurred_at: card?.occurred_at ?? doc?.metadata?.date ?? null };
  if (!text) return { ...base, empty: true };
  return find ? { ...base, find, passages: passagesAround(text, find), total_chars: text.length } : { ...base, ...page(text, offset, limit) };
}
