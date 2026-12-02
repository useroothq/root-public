// Who memory belongs to (the agreed model, Bennet, 2026-11-17; visibility audit G1, G11).
//
// Three layers. Record (company, person, deal and CRM fields) is the workspace's. Raw (an email's text,
// a transcript, a note) is the people on that conversation's. Memory (facts, points, Pulse topics) sits
// between: it is the workspace's only when it came from a BUSINESS conversation, otherwise its owner's.
//
//   business  a sale or customer call, or a prospect, customer or CRM person on the conversation, from a
//             work mailbox
//   private   partner, internal, personal and other calls; a friend, network or teammate read of the
//             call forces private; anything from a personal mailbox
//
// Two workspace settings move the line: "Share memory from business conversations" (on by default; off
// keeps every fact with its owner) and "Partner calls count as business" (off by default).
//
// The quote rule (Bennet, 2026-11-17, superseding the 2026-10-21 rule that hid every email quote from a
// non-participant): a point from a business conversation may carry ONE short quote, about 25 words, with
// its source label ("Dana Whitlock, call, 4 Nov"). Never a quote from a personal or internal conversation.
//
// The same rule runs in SQL (remark_memory_visibility, migration 2026_11_21_memory_visibility.sql) for
// facts already on file; change one, change both.

/** Frames the conversation reader gives a call (engineV2/prompts.mjs). */
export const SALE_FRAMES = new Set(['sale', 'customer']);
/** A call relationship or a person's group that makes a conversation business. */
export const BUYER_GROUPS = new Set(['prospect', 'customer']);
/** A call relationship that keeps a conversation private, whatever the frame. */
export const PRIVATE_GROUPS = new Set(['friend', 'network', 'teammate']);

/**
 * The class of one conversation: 'business', 'partner' or 'private'. Pure.
 * @param {{ frameType?: string|null, callGroup?: string|null, peopleGroups?: string[], crmPerson?: boolean, personalMailbox?: boolean }} c
 */
export function conversationClass({ frameType = null, callGroup = null, peopleGroups = [], crmPerson = false, personalMailbox = false } = {}) {
  if (personalMailbox) return 'private';
  if (callGroup && PRIVATE_GROUPS.has(callGroup)) return 'private';
  if (frameType === 'personal' || frameType === 'internal') return 'private';
  if (SALE_FRAMES.has(frameType)) return 'business';
  if (callGroup && BUYER_GROUPS.has(callGroup)) return 'business';
  if (callGroup === 'partner' || frameType === 'partner_planning') return 'partner';
  if ((peopleGroups ?? []).some(g => BUYER_GROUPS.has(g)) || crmPerson) return 'business';
  return 'private';
}

/**
 * A conversation's class from what we hold on it: the class its notes were stamped with when it was
 * read (engineV2/file.mjs), else the rule above over its card's frame and relationship. "Keep private"
 * on the card makes it private. Unknown is private. Pure.
 * @param {{ call_type?: string|null, relationship?: string|null, memory_visibility?: string|null }|null} card
 * @param {{ conversation_class?: string|null }|null} meta  the call's notes' metadata
 */
export function cardClass(card, meta = null) {
  if (card?.memory_visibility === 'private') return 'private';
  const stamped = meta?.conversation_class;
  if (stamped === 'business' || stamped === 'partner' || stamped === 'private') return stamped;
  return conversationClass({ frameType: card?.call_type ?? null, callGroup: card?.relationship ?? null });
}

/**
 * Is this conversation the workspace's, not only its owner's and the people on it (GET-1434, GET-1435)?
 * Yes when its owner chose Share memory on the card, when it is business, or when it is a partner call
 * and the workspace counts partner calls as business. A personal or internal call never is, and nor is
 * one we cannot class. Readers that open a conversation to people who were not on it (the conversations
 * list, the Message content setting) ask this first. Pure.
 */
export function openToWorkspace(card, meta = null, { partnerIsBusiness = false } = {}) {
  if (card?.memory_visibility === 'shared') return true;
  const cls = cardClass(card, meta);
  return cls === 'business' || (cls === 'partner' && partnerIsBusiness === true);
}

/**
 * A fact's visibility from its conversation's class and the workspace's settings: 'shared' or 'personal'. Pure.
 * @param {'business'|'partner'|'private'} cls
 * @param {{ shareBusiness?: boolean, partnerIsBusiness?: boolean }} settings
 */
export function memoryVisibilityOf(cls, { shareBusiness = true, partnerIsBusiness = false } = {}) {
  if (!shareBusiness) return 'personal';
  if (cls === 'business') return 'shared';
  if (cls === 'partner' && partnerIsBusiness) return 'shared';
  return 'personal';
}

/** Is this fact from a business conversation (one that may carry a short quote to others)? Pure. */
export function isBusinessFact(metadata) {
  const m = metadata && typeof metadata === 'object' ? metadata : {};
  if (m.visibility === 'personal') return false;
  if (m.conversation_class) return m.conversation_class === 'business' || (m.conversation_class === 'partner' && m.visibility === 'shared');
  return SALE_FRAMES.has(m.frame_type);
}

export const QUOTE_WORDS = 25;

/** A quote cut to about 25 words, on a word boundary, with an ellipsis when cut. Pure. */
export function shortQuote(text, max = QUOTE_WORDS) {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const words = s.split(' ');
  if (words.length <= max) return s;
  return `${words.slice(0, max).join(' ').replace(/[,;:.!?-]+$/, '')}…`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** The channel a fact came from, in one word: call, email, message, note. Pure. */
export function channelOf(metadata) {
  const m = metadata && typeof metadata === 'object' ? metadata : {};
  const ref = String(m.source_ref ?? '');
  const sig = String(m.signal_type ?? '');
  if (/^email|email_/.test(sig) || /gmail|outlook|email/.test(ref)) return 'email';
  if (/linkedin|slack|whatsapp/.test(sig) || /linkedin|slack|whatsapp/.test(ref)) return 'message';
  if (/^source:\/\/(fireflies|fathom|granola|wispr|fellow|recall|ringcentral|gong|zoom|google_meet|meeting|otter|avoma|tldv|chorus|meet)\//.test(ref) || m.engine === 'v2') return 'call';
  return 'note';
}

/** "Dana Whitlock, call, 4 Nov": who said it, where, when. Pure. */
export function quoteLabel({ speaker = null, metadata = null, said_at = null } = {}) {
  const who = speaker ?? metadata?.speaker ?? null;
  const d = said_at ? new Date(said_at) : null;
  const when = d && !Number.isNaN(d.getTime()) ? `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}` : null;
  return [who, channelOf(metadata), when].filter(Boolean).join(', ');
}

/**
 * The quote a reader gets on a fact (the one place the quote rule is applied). The fact's owner, and a
 * reader who may open its source, get the words as they were. Anyone else: a short quote with its
 * label when the conversation was business, else nothing. The system (no viewer) reads everything.
 * -> { quote, quote_label, quote_short } or { quote: null }. Pure.
 * @param {{ quote?: string|null, metadata?: object, said_at?: string|null }} fact
 * @param {{ viewerUserId?: string|null, canOpenSource?: boolean, system?: boolean }} reader
 */
export function quoteForReader(fact, { viewerUserId = null, canOpenSource = false, system = false } = {}) {
  const quote = fact?.quote ?? fact?.metadata?.quote ?? null;
  if (!quote) return { quote: null };
  const meta = fact?.metadata ?? {};
  if (system || canOpenSource || (viewerUserId && meta.owner_user_id === viewerUserId)) return { quote };
  if (!isBusinessFact(meta)) return { quote: null };
  return { quote: shortQuote(quote), quote_label: quoteLabel({ metadata: meta, said_at: fact?.said_at ?? null }), quote_short: true };
}
