/**
 * Mentions from external conversations (GET-1152, slice 2): calls with customers, email threads,
 * DMs and Slack.
 *
 * No model call is added to read them. The claim extractor that already reads every external
 * conversation is asked for one more thing, in the same answer: a `mentions[]` element at the end
 * of its JSON array (MENTIONS_PROMPT, interpolated once into the shared extraction system prompt).
 * The reply reader takes that element out before it counts facts (splitMentionElements), so a
 * mention never reads as a malformed fact and never triggers a repair turn. The writer
 * (apps/worker/src/memory/sourceMentions.mjs) grounds, resolves (one judge call per conversation)
 * and stores them, the same way slice 1 stores an internal call's.
 *
 * Everything here is pure.
 */
import { parseSummaryMentions } from '../db/meetingSummaries.js';
import { matchShape } from './lines.js';
import { normalizeName } from './names.js';
import type { MemoryChannel, SpokenMention } from './types.js';

/** The key of the one extra element the extractor appends to its array. */
export const MENTIONS_KEY = 'mentions';
/** Mentions per answer, so the extra element never crowds out the facts in the token budget. */
export const MAX_MENTIONS_PER_ANSWER = 8;

/**
 * The prompt fragment. It sits in the shared extraction system prompt, so the 1:1 prompt and the
 * meeting prompt both carry it and both stay one call. Invented names only.
 */
export const MENTIONS_PROMPT = `MENTIONS (memory) — besides the facts, list the third parties the conversation names: people and companies who are NOT on it. Not the attendees, not the people the email or message is from or to, not anyone on our side, not our own company, not software tools. Customers, prospects, partners, investors, other accounts, and the people at them, including ones named only in passing.
Put them in ONE extra element at the END of the same JSON array: {"mentions": [{"name": "...", "kind": "person|company", "quote": "...", "why": "...", "share": "main|aside", "speaker": "...", "standing": "...", "sensitive": false}]}. Leave the element out when nobody is named. With no facts but some mentions, the answer is [{"mentions": [...]}].
- "name": as written or said ("the Leeds team" when no name was given). A person and their company are two items. When a name is corrected ("not Corwin, it was Corvin"), list only the corrected one.
- "quote": the shortest verbatim line where it comes up, max 20 words, copied exactly. "why": a few words on why it came up.
- "share": "main" when the conversation is about it, "aside" when it came up in passing. "speaker": the label of who said or wrote the quote, "" if unknown.
- "standing": first_hand, hearsay (someone told them), relayed (reading out someone else's words), guess, plan, hypothetical (an example, "let's say ..."), joke.
- "sensitive": true for health, family, someone's money, or anything said to be kept quiet.
- In an email, a sentence repeated in quoted history counts once. An email address is never a name.
- At most ${MAX_MENTIONS_PER_ANSWER} mentions. They are not facts and never count toward the fact ceiling.`;

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** The extra element: an object holding a `mentions` array and no fact of its own. */
export function isMentionsElement(v: unknown): boolean {
  return isObj(v) && Array.isArray(v[MENTIONS_KEY]) && !(typeof v.content === 'string' && v.content.trim());
}

/** An answer's array → its facts and the raw mentions riding along. Facts keep their order. */
export function splitMentionElements(arr: unknown[] | null | undefined): { facts: unknown[]; mentions: unknown[] } {
  const facts: unknown[] = [];
  const mentions: unknown[] = [];
  for (const el of arr ?? []) {
    if (isMentionsElement(el)) mentions.push(...((el as Record<string, unknown>)[MENTIONS_KEY] as unknown[]));
    else facts.push(el);
  }
  return { facts, mentions };
}

/** Same shape as the model door's parseJsonArray: the outermost [...] of the text, or null. */
function outerArray(text: string): unknown[] | null {
  const s = text.indexOf('['), e = text.lastIndexOf(']');
  if (s === -1 || e < s) return null;
  try { const v = JSON.parse(text.slice(s, e + 1)); return Array.isArray(v) ? v : null; } catch { return null; }
}

/**
 * The raw mentions in one model answer, or null when the answer holds no readable JSON. Reads the
 * array form, and the object form a model sometimes writes instead ({"facts": [...], "mentions": [...]}).
 */
export function mentionsFromAnswer(text: string | null | undefined): unknown[] | null {
  const t = String(text ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const arr = outerArray(t) ?? outerArray(t.replace(/,\s*([\]}])/g, '$1'));
  if (arr) return splitMentionElements(arr).mentions;
  const s = t.indexOf('{'), e = t.lastIndexOf('}');
  if (s === -1 || e < s) return null;
  try {
    const o = JSON.parse(t.slice(s, e + 1));
    return isObj(o) && Array.isArray(o[MENTIONS_KEY]) ? (o[MENTIONS_KEY] as unknown[]) : null;
  } catch { return null; }
}

/** Words that make a line an example, whatever standing the model gave it. */
// Not "for example": that usually introduces a real case ("Fernway, for example, moved").
const HYPOTHETICAL = /\b(let'?s say|let us say|suppose|supposing|imagine|hypothetically|what if)\b/i;

/** "let's say Corwin from Fernway signs": an example, never memory about Corwin. */
export function looksHypothetical(quote: string | null | undefined): boolean {
  return HYPOTHETICAL.test(matchShape(quote));
}

/**
 * Raw mentions → clean SpokenMentions: the internal summary's parser (same fields, same standing
 * synonyms), plus a guard of our own: a quote that is plainly an example is a hypothetical even
 * when the model called it first-hand. Duplicates (same name, kind and quote) collapse to one.
 */
export function parseExternalMentions(raw: unknown[] | null | undefined): SpokenMention[] {
  const out: SpokenMention[] = [];
  const seen = new Set<string>();
  for (const m of parseSummaryMentions(raw ?? [])) {
    const k = mentionKey(m);
    if (seen.has(k)) continue;
    seen.add(k);
    const standing = (m.standing === 'first_hand' || m.standing === 'guess' || m.standing === 'plan') && looksHypothetical(m.quote)
      ? 'hypothetical' : m.standing;
    out.push({ ...m, standing });
  }
  return out;
}

/** One mention's identity within a source: name, kind and quote, each in its compare shape. */
export function mentionKey(m: Pick<SpokenMention, 'name' | 'kind' | 'quote'>): string {
  return `${normalizeName(m.name, m.kind)}|${m.kind}|${matchShape(m.quote)}`;
}

const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}/i;
const DOMAIN_ONLY = /^([a-z0-9-]+\.)+[a-z]{2,}$/i;

/**
 * A name that is an identifier (an email address, a bare domain). Identifiers count only from a
 * conversation's participant headers, never from body text, so such a mention is never resolved.
 */
export function isIdentifierName(name: string | null | undefined): boolean {
  const s = String(name ?? '').trim();
  return EMAIL.test(s) || DOMAIN_ONLY.test(s);
}

/**
 * The Memory tab's channel for an external conversation, from the extractor's `type` and the
 * activity's `source`. Null for what is not a conversation (our own agent's research brief).
 */
export function channelForSource(type: string | null | undefined, source: string | null | undefined): MemoryChannel | null {
  const t = String(type ?? '').toLowerCase();
  const s = String(source ?? '').toLowerCase();
  if (t === 'research_brief') return null;
  if (t === 'meeting_held' || t.startsWith('call')) return 'call';
  if (t.startsWith('slack') || s.startsWith('slack')) return 'slack';
  if (t.startsWith('email') || /gmail|outlook|email|imap|smartlead|instantly/.test(s)) return 'email';
  if (t.startsWith('linkedin') || t === 'conversation_thread' || /linkedin|heyreach|unipile|expandi|waalaxy|dm/.test(s)) return 'dm';
  if (t === 'reply' || t === 'positive_reply') return 'email';
  return null;
}

// ── Email: quoted history and forwards ───────────────────────────────────────

/** "On Tue, 3 Nov 2026 at 10:02, Odile Brand <odile@fernway.example> wrote:" (may wrap one line). */
const REPLY_HEADER = /^(on\b.{0,240}\bwrote:|-{2,}\s*original message\s*-{2,}|_{5,}\s*$|from:\s.+$\n(sent|date):\s)/im;
const FORWARD_HEADER = /^(-{2,}\s*forwarded message\s*-{2,}|begin forwarded message:)/im;

export interface EmailParts {
  /** What this message's author wrote. */
  own: string;
  /** Earlier messages quoted under a reply ("On … wrote:", "> …"). */
  quoted: string;
  /** A forwarded message's text. */
  forwarded: string;
}

/** One email body → what its author wrote, the reply history it quotes, and what it forwards. */
export function splitEmailBody(body: string | null | undefined): EmailParts {
  let text = String(body ?? '');
  let forwarded = '';
  const fwd = FORWARD_HEADER.exec(text);
  if (fwd) { forwarded = text.slice(fwd.index); text = text.slice(0, fwd.index); }
  let quoted = '';
  // "On Tue … Odile Brand\n<odile@…> wrote:" wraps: join one line break before testing.
  const joined = text.replace(/(\bon\b[^\n]{0,200})\n([^\n]{0,120}\bwrote:)/gi, '$1 $2');
  const rep = REPLY_HEADER.exec(joined);
  text = rep ? joined.slice(0, rep.index) : joined;
  if (rep) quoted = joined.slice(rep.index);
  const own: string[] = [];
  for (const line of text.split('\n')) {
    if (/^\s*>/.test(line)) quoted += `\n${line.replace(/^\s*>+\s?/, '')}`;
    else own.push(line);
  }
  return { own: own.join('\n'), quoted: quoted.replace(/^\s*>+\s?/gm, ''), forwarded };
}

export interface EmailMessageText { id: string; body: string | null | undefined; from?: string | null }

export interface PlacedMention { mention: SpokenMention; messageId: string | null; where: 'own' | 'quoted' | 'forwarded' | 'unknown' }

/**
 * Where each mention of an email conversation was written, and which ones count. The same
 * sentence quoted down a thread counts once, at the earliest message whose author wrote it
 * (keyed by message id and quote). A quote found only in quoted reply history counts only when no
 * earlier message covers it: in a thread that is when no message wrote it itself; for a single
 * message read on its own (`historyCovered`), the messages it quotes were read on their own, so
 * its reply history never counts. A forward is new text either way, unless a message wrote it.
 * A mention whose quote is in none of them is kept (the resolver grounds it, or lowers it).
 */
export function placeEmailMentions(mentions: SpokenMention[], messages: EmailMessageText[], opts: { historyCovered?: boolean } = {}): PlacedMention[] {
  const parts = messages.map(m => ({ id: m.id, ...splitEmailBody(m.body) }))
    .map(p => ({ id: p.id, own: matchShape(p.own), quoted: matchShape(p.quoted), forwarded: matchShape(p.forwarded) }));
  const out: PlacedMention[] = [];
  const seen = new Set<string>();
  for (const said of mentions) {
    // A line copied out of quoted history may keep its "> " markers: they are not words.
    const m = said.quote ? { ...said, quote: said.quote.replace(/^\s*(>\s*)+/, '').trim() || null } : said;
    const q = matchShape(m.quote);
    let placed: PlacedMention;
    if (q.length < 3) placed = { mention: m, messageId: null, where: 'unknown' };
    else {
      const own = parts.find(p => p.own.includes(q));
      const fwd = parts.find(p => p.forwarded.includes(q));
      const quo = parts.find(p => p.quoted.includes(q));
      if (own) placed = { mention: m, messageId: own.id, where: 'own' };
      else if (fwd) placed = { mention: m, messageId: fwd.id, where: 'forwarded' };
      else if (quo) {
        if (opts.historyCovered) continue;
        placed = { mention: m, messageId: quo.id, where: 'quoted' };
      } else placed = { mention: m, messageId: null, where: 'unknown' };
    }
    const k = `${placed.messageId ?? '-'}|${mentionKey(m)}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(placed);
  }
  return out;
}
