// The card for an email thread or a Slack conversation, read (GET-1813).
//
// A call's card is written by the call read (conversationCard.mjs). An email thread or a Slack
// conversation only had an unread card (GET-1746): who, which account, the subject, the date. An
// agent could list it but not tell what it was about without opening every one.
//
// A thread is not a call. A call happens once; a thread grows over days, and what matters is where
// it stands: what it is about, what was asked, who owes the next reply, any date or commitment. So:
//   - it is read once it has settled, THREAD_SETTLE_MS after its last message, so a back-and-forth
//     of five replies in an afternoon is read once, not five times;
//   - a new message puts the card back to unread (filedCards.mjs keeps the old summary meanwhile),
//     and it is read again once that message has settled;
//   - its tags are the calls' vocabulary (topics, promoted after PROMOTE_AT uses; mentions), plus
//     facets for its state: <email|slack>:awaiting-us / awaiting-them, and intent:<what it is>.
//
// The summary is what was said, so it follows the Raw data setting wherever it is served, like a
// call's (GET-1269). The model is the brief writer's (insightBoardModel: Haiku 4.5 by default).

import { normalizeTag, mentionsOf, saveConversationCard, markConversationFailed } from './conversationCard.mjs';

/** A thread is read this long after its last message. */
export const THREAD_SETTLE_MS = 10 * 60 * 1000;
/** The most of a thread the reader sees: the newest messages, whole, up to this many characters. */
export const THREAD_CARD_MAX_CHARS = 14_000;

const SUMMARY_MAX = 600;
const NEXT_MAX = 240;
const TOPICS_MAX = 4;
const INTENTS = ['intro', 'scheduling', 'discovery', 'pricing', 'proposal', 'contract', 'onboarding', 'support', 'follow-up', 'internal', 'automated', 'other'];
const WAITING = new Set(['us', 'them', 'nobody']);
const EMAIL_PROPS = ['interaction.email_sent', 'interaction.email_received'];

const must = (r) => { if (r?.error) throw new Error(r.error.message ?? String(r.error)); return r?.data; };
const clip = (s, n) => { const t = String(s ?? '').replace(/\s+/g, ' ').trim(); return t ? t.slice(0, n) : null; };

/**
 * The newest messages of a thread that fit in `max` characters, oldest first, each whole. Older
 * ones that do not fit are counted in a first line. `messages`: [{ at, who, side, text }]. Pure.
 */
export function threadText(messages, max = THREAD_CARD_MAX_CHARS) {
  const lines = (messages ?? []).filter((m) => String(m?.text ?? '').trim())
    .map((m) => `[${String(m.at ?? '').slice(0, 16).replace('T', ' ')}] ${m.who ?? 'Unknown'} (${m.side === 'us' ? 'us' : m.side === 'them' ? 'them' : 'unknown'}):\n${String(m.text).trim()}`);
  const kept = [];
  let used = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i].length > max ? `${lines[i].slice(0, max)} [cut]` : lines[i];
    if (kept.length && used + l.length > max) break;
    kept.unshift(l);
    used += l.length + 2;
  }
  const dropped = lines.length - kept.length;
  return [dropped ? `(${dropped} earlier message${dropped === 1 ? '' : 's'} not shown)` : null, ...kept].filter(Boolean).join('\n\n');
}

/** The prompt for one thread's card. Pure. */
export function threadCardPrompt({ kind, title = null, company = null, text }) {
  const what = kind === 'slack' ? 'a Slack conversation' : 'an email thread';
  return `You write the card for ${what} that ${company ? `${company} (us)` : 'our company (us)'} had. A salesperson or an agent reads the card to decide whether to open the thread, so it must say where things stand, not retell every message.

${title ? `Subject: ${title}\n` : ''}Messages, oldest first ("us" is our side, "them" the other side):

${text}

Answer with JSON only:
{
  "summary": "Two or three plain sentences, at most 600 characters. What the thread is about, what was asked or offered, and where it stands now (who is waiting on whom). Name people and dates as they appear. No greeting, no 'This thread'.",
  "next_step": "The next step someone committed to or is clearly owed, with who and when if stated, in one sentence. null if there is none.",
  "waiting_on": "us | them | nobody: who owes the next reply. 'us' when their last message asks something we have not answered.",
  "intent": "one of ${INTENTS.join(' | ')}. 'automated' for newsletters, notifications and receipts.",
  "topics": ["Up to ${TOPICS_MAX} short labels (one to three words) for what was discussed, e.g. 'Security review', 'Seat pricing'. Not names of people or companies."],
  "discussed": [{ "name": "a company, competitor, product or tool named", "what": "company | competitor | product | tool" }]
}`;
}

/** The model's answer as card fields, or null when it is not a usable answer. Pure. */
export function parseThreadCard(text) {
  const raw = String(text ?? '');
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  let o;
  try { o = JSON.parse(raw.slice(start, end + 1)); } catch { return null; }
  const summary = clip(o?.summary, SUMMARY_MAX);
  if (!summary) return null;
  const next = typeof o.next_step === 'string' && !/^null$/i.test(o.next_step.trim()) ? clip(o.next_step, NEXT_MAX) : null;
  const waiting = WAITING.has(String(o.waiting_on ?? '').trim().toLowerCase()) ? String(o.waiting_on).trim().toLowerCase() : 'nobody';
  const intent = INTENTS.includes(normalizeTag(o.intent)) ? normalizeTag(o.intent) : 'other';
  const topics = [...new Set((Array.isArray(o.topics) ? o.topics : []).map(normalizeTag).filter(Boolean))].slice(0, TOPICS_MAX).sort();
  const mentions = mentionsOf({ frame: { discussed: Array.isArray(o.discussed) ? o.discussed : [] } });
  return { summary, next_step: next, waiting_on: waiting, intent, topics, mentions };
}

/** The fixed facets of a read thread, sorted. Pure. */
export function threadFacets(kind, parsed) {
  const prefix = kind === 'slack' ? 'slack' : 'email';
  const out = [`intent:${parsed.intent}`];
  if (parsed.waiting_on === 'us' || parsed.waiting_on === 'them') out.push(`${prefix}:awaiting-${parsed.waiting_on}`);
  if (parsed.next_step) out.push(`${prefix}:next-step`);
  return out.sort();
}

/** The card fields a read writes, over the card on file (`card`: { ref, tool, kind, title }). Pure. */
export function threadCardFrom(card, parsed) {
  return {
    ref: card.ref, tool: card.tool, kind: card.kind, title: card.title ?? null,
    summary: parsed.summary, next_step: parsed.next_step,
    facets: threadFacets(card.kind, parsed), topics: parsed.topics, mentions: parsed.mentions,
    read_status: 'read', read_error: null,
  };
}

/**
 * An email thread's words as the reader sees them: every filed message, whoever may read it (the
 * card's summary is judged at serve time, like a call's). One message is filed once per person on
 * it, so messages are kept once by their id. `bulk` when every message is bulk mail (a newsletter,
 * a notification): nothing a model needs to read. -> { text, bulk } ('' text: nothing to read).
 */
export async function emailThreadText(supabase, workspaceId, ref) {
  const threadId = String(ref ?? '').split('/').slice(3).join('/');
  if (!threadId || threadId.startsWith('subj-')) return { text: '', bulk: false };
  const rows = must(await supabase.from('observations').select('id, property, observed_at, external_id, raw')
    .eq('workspace_id', workspaceId).in('property', EMAIL_PROPS).eq('raw->>thread_id', threadId)
    .order('observed_at', { ascending: true }).limit(400)) ?? [];
  const seen = new Set();
  const messages = [];
  let bulk = rows.length > 0;
  for (const r of rows) {
    const body = String(r.raw?.text ?? r.raw?.body_text ?? '').trim();
    const key = r.raw?.message_id ?? r.external_id ?? `${r.observed_at}|${body.slice(0, 80)}`;
    if (!body || seen.has(key)) continue;
    seen.add(key);
    if (!r.raw?.bulk) bulk = false;
    const from = r.raw?.from ?? r.raw?.participants?.from ?? null;
    const outbound = r.raw?.is_outbound ?? r.property === 'interaction.email_sent';
    messages.push({ at: r.observed_at, who: typeof from === 'string' ? from : from?.name ?? from?.email ?? null,
      side: outbound ? 'us' : 'them', text: body });
  }
  return { text: threadText(messages), bulk: bulk && messages.length > 0 };
}

/**
 * A Slack conversation's words, from what the Slack read already prepared (evidence: [{ speaker,
 * side: internal|external|unknown, text, occurredAt }]). Pure.
 */
export function slackThreadText(evidence) {
  return threadText((evidence ?? []).filter((m) => m.side === 'internal' || m.side === 'external')
    .map((m) => ({ at: m.occurredAt, who: m.speaker, side: m.side === 'internal' ? 'us' : 'them', text: m.text })));
}

/**
 * A Slack conversation's card as filed, from what the Slack read prepared: `ref` its source base
 * (source://slack/<team>/<channel>/<conversation>), `evidence` its messages, `ownerUserId` set for a
 * teammate's own DM (private to them, like their email). Null when no one on it is known. Pure.
 */
export function slackCardBase({ ref, evidence, ownerUserId = null }) {
  const live = (evidence ?? []).filter((m) => (m.side === 'internal' || m.side === 'external') && String(m.text ?? '').trim());
  if (!ref || !live.length) return null;
  const people = new Map();
  for (const m of live) {
    const key = m.contactId ?? `${m.side}:${m.speaker}`;
    if (!people.has(key)) people.set(key, { entity_id: m.contactId ?? null, name: m.speaker ?? null, side: m.side === 'internal' ? 'us' : 'them' });
  }
  const first = String(live[0].text).replace(/<@[A-Z0-9]+(?:\|[^>]*)?>/g, '@someone').replace(/\s+/g, ' ').trim();
  return {
    ref, tool: 'slack', kind: 'slack',
    title: first.length > 80 ? `${first.slice(0, 77)}...` : first,
    occurred_at: live.map((m) => m.occurredAt).filter(Boolean).sort().at(-1) ?? null,
    participants: [...people.values()].sort((a, b) => (a.side === 'us' ? 0 : 1) - (b.side === 'us' ? 0 : 1)),
    account_id: live.find((m) => m.side === 'external' && m.companyId)?.companyId ?? null,
    owner_user_id: ownerUserId,
    // A teammate's own DM is theirs. A channel someone connected to Root with a customer on it is
    // the team's, like its facts; one with only us on it is internal, and stays private.
    memory_visibility: ownerUserId ? 'private' : live.some((m) => m.side === 'external' && m.contactId) ? 'shared' : 'auto',
  };
}

/**
 * Read one thread and write its card. `card`: the card's fields as filed ({ ref, tool, kind, title,
 * occurred_at, owner_user_id }, plus participants / account_id when the caller files it first).
 * `ask(prompt)` returns the model's text. -> 'read' | 'failed' | 'empty'
 */
export async function writeThreadCard(supabase, workspaceId, card, { text, ask, company = null }) {
  if (!String(text ?? '').trim()) return 'empty';
  let parsed = null;
  let error = null;
  try {
    parsed = parseThreadCard(await ask(threadCardPrompt({ kind: card.kind, title: card.title, company, text })));
    if (!parsed) error = 'no usable answer';
  } catch (err) {
    error = err?.message ?? String(err);
  }
  if (!parsed) {
    await markConversationFailed(supabase, workspaceId, { ref: card.ref, title: card.title, occurredAt: card.occurred_at ?? null, ownerUserId: card.owner_user_id ?? null, error });
    return 'failed';
  }
  const extra = {};
  for (const k of ['participants', 'account_id', 'occurred_at', 'owner_user_id', 'memory_visibility']) if (card[k] !== undefined) extra[k] = card[k];
  await saveConversationCard(supabase, workspaceId, { ...extra, ...threadCardFrom(card, parsed) });
  return 'read';
}

/**
 * The sweep: every unread email card whose last message is at least THREAD_SETTLE_MS old, newest
 * first, up to `limit`, read and written. A failed read is tried again on the next new message.
 * `ask(prompt, workspaceId)`; `mayRead(workspaceId)` -> boolean (credits, own-plan reading).
 * -> { read, failed, empty, bulk, skipped }
 */
export async function readSettledThreadCards(supabase, { ask, mayRead = async () => true, companyOf = async () => null, now = Date.now(), limit = 20, workspaceId = null } = {}) {
  const cutoff = new Date(now - THREAD_SETTLE_MS).toISOString();
  let q = supabase.from('conversations').select('workspace_id, ref, tool, kind, title, occurred_at, owner_user_id')
    .eq('kind', 'email_thread').eq('read_status', 'unread').lte('occurred_at', cutoff)
    .order('occurred_at', { ascending: false }).limit(limit);
  if (workspaceId) q = q.eq('workspace_id', workspaceId);
  // Settled means its last message is at least THREAD_SETTLE_MS old; a card with no date is not read.
  const due = (must(await q) ?? []).filter((c) => c.occurred_at && Date.parse(c.occurred_at) <= Date.parse(cutoff));
  const out = { read: 0, failed: 0, empty: 0, bulk: 0, skipped: 0 };
  const allowed = new Map();
  for (const card of due) {
    const ws = card.workspace_id;
    if (!allowed.has(ws)) allowed.set(ws, await mayRead(ws).catch(() => false));
    if (!allowed.get(ws)) { out.skipped += 1; continue; }
    try {
      const { text, bulk } = await emailThreadText(supabase, ws, card.ref);
      if (bulk) {
        // Bulk mail is listed as what it is, without a model read.
        await saveConversationCard(supabase, ws, { ref: card.ref, tool: card.tool, kind: card.kind, title: card.title ?? null,
          summary: null, next_step: null, facets: ['intent:automated'], topics: [], mentions: [], read_status: 'read', read_error: null });
        out.bulk += 1;
        continue;
      }
      const r = text
        ? await writeThreadCard(supabase, ws, card, { text, ask: (p) => ask(p, ws), company: await companyOf(ws).catch(() => null) })
        : 'empty';
      if (r === 'empty') {
        // Nothing to read (a thread of empty bodies, or one grouped by subject): a card that says so,
        // so it is not picked again every pass.
        await markConversationFailed(supabase, ws, { ref: card.ref, error: 'no message text to read' });
      }
      out[r] += 1;
    } catch (err) {
      console.warn(`[THREAD_CARDS] ${ws} ${card.ref}: ${err.message}`);
      out.failed += 1;
    }
  }
  return out;
}
