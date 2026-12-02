// A teammate's own WhatsApp (GET-1354), read through Unipile like their LinkedIn.
//
// Each member links their WhatsApp in Unipile's hosted window (a QR code, as a linked device). What
// comes in is that person's 1:1 chats, and only some of them:
//   - a group, a broadcast list, a channel or a status update is never read;
//   - the other person must have a phone number WhatsApp shows us (a privacy-hidden "@lid" contact
//     has none, so it is skipped);
//   - that number must match exactly one person already in the workspace, by their Phone field.
//     Nobody is created from a WhatsApp chat: a chat with your family stays in WhatsApp;
//   - that person must not be a teammate.
// A matched message is filed on the person as `whatsapp_message`, owned by the member who connected.
// It is a private message type (privacy/messagePrivacy.mjs): everyone sees that it happened, only
// the owner reads the words.
//
// Used by the API (history read on connect) and the worker (Unipile's message webhook).
import { logActivity } from '../db/activities.js';
import { isEntityInternal } from '../db/teamMembers.js';

export const WHATSAPP_PROVIDER = 'whatsapp';
export const WHATSAPP_HISTORY_DAYS = 30;
const DAY = 86_400_000;
const MAX_CHAT_PAGES = 20;     // 250 a page: the 5,000 most recent chats
const MAX_MESSAGE_PAGES = 10;  // 250 a page, per chat, inside the history window

/** Unipile's API base and headers, from UNIPILE_DSN and UNIPILE_API_KEY. Throws when unset. */
export function unipileConfig(env = process.env) {
  if (!env.UNIPILE_DSN || !env.UNIPILE_API_KEY) throw new Error('unipile_not_configured');
  return {
    base: `https://${env.UNIPILE_DSN}/api/v1`,
    headers: { 'X-API-KEY': env.UNIPILE_API_KEY, accept: 'application/json', 'Content-Type': 'application/json' },
  };
}

/** A small Unipile client: get(path, query) and post/del. Injected in tests. */
export function unipileApi({ env = process.env, fetchImpl = fetch } = {}) {
  const call = async (method, path, { query, body } = {}) => {
    const { base, headers } = unipileConfig(env);
    const url = new URL(`${base}${path}`);
    for (const [k, v] of Object.entries(query ?? {})) if (v != null && v !== '') url.searchParams.set(k, String(v));
    const res = await fetchImpl(url, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
    if (!res.ok) throw new Error(`unipile_${method.toLowerCase()}_${res.status}`);
    return res.status === 204 ? null : res.json().catch(() => null);
  };
  return {
    get: (path, query) => call('GET', path, { query }),
    post: (path, body) => call('POST', path, { body }),
    del: (path) => call('DELETE', path),
  };
}

// WhatsApp ids: "<digits>@s.whatsapp.net" (or the older "@c.us") is a person, "@g.us" a group,
// "@broadcast" a list or status, "@newsletter" a channel, "@lid" a person whose number is hidden.
const PERSON_SUFFIX = /@(s\.whatsapp\.net|c\.us)$/i;
const NOT_A_PERSON = /@(g\.us|broadcast|newsletter|lid)$/i;

/** The phone number in a WhatsApp person id, as E.164 ("+33612345678"); null for anything else. */
export function whatsappPhone(providerId) {
  const id = String(providerId ?? '').trim();
  if (!id || NOT_A_PERSON.test(id)) return null;
  const local = PERSON_SUFFIX.test(id) ? id.replace(PERSON_SUFFIX, '') : /^\+?\d+$/.test(id) ? id : null;
  if (!local) return null;
  const digits = local.split(':')[0].replace(/\D/g, '');   // a device suffix ("…:12@") is not the number
  return digits.length >= 7 && digits.length <= 15 ? `+${digits}` : null;
}

/** Is this Unipile chat (list item or webhook body) a 1:1 chat with a person? */
export function isOneToOneChat(chat) {
  if (!chat || typeof chat !== 'object') return false;
  if (chat.is_group === true || chat.is_group === 1) return false;
  const ids = [chat.provider_id, chat.provider_chat_id, chat.attendee_provider_id].filter(Boolean).map(String);
  if (ids.some((id) => /@(g\.us|broadcast|newsletter)$/i.test(id))) return false;
  // A webhook body lists the chat's people; more than two is a group even without the flag.
  if (Array.isArray(chat.attendees) && chat.attendees.length > 2) return false;
  return true;
}

/** The ways a phone number may already be stored on a person: E.164 and its bare digits. */
export function phoneVariants(e164) {
  const digits = String(e164 ?? '').replace(/\D/g, '');
  return digits ? [`+${digits}`, digits] : [];
}

/**
 * The one person in the workspace with this phone number, or null. Two people sharing the number
 * is not a match: the chat is left alone rather than filed on the wrong record.
 */
export async function personByPhone(db, workspaceId, e164) {
  const ids = new Set();
  for (const v of phoneVariants(e164)) {
    const { data, error } = await db.from('claims').select('entity_id')
      .eq('workspace_id', workspaceId).in('property', ['phone', 'mobile'])
      .eq('value', JSON.stringify(v)).is('invalid_at', null).limit(5);
    if (error) throw error;
    for (const r of data ?? []) if (r.entity_id) ids.add(r.entity_id);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

/** The text a message shows: its words, or what it carried when it has none. */
export function whatsappMessageText(msg) {
  const text = typeof msg?.text === 'string' ? msg.text
    : typeof msg?.message === 'string' ? msg.message
    : typeof msg?.message?.text === 'string' ? msg.message.text : '';
  if (text.trim()) return text.trim();
  const a = Array.isArray(msg?.attachments) ? msg.attachments[0] : null;
  if (!a) return '';
  const t = String(a.type ?? '').toLowerCase();
  const mime = String(a.mimetype ?? a.mime_type ?? '').toLowerCase();
  if (a.voice_note || /audio|voice/.test(t) || mime.startsWith('audio/')) return '[Voice note]';
  if (/img|image|photo/.test(t) || mime.startsWith('image/')) return '[Image]';
  if (/video/.test(t) || mime.startsWith('video/')) return '[Video]';
  return '[Attachment]';
}

/**
 * File one message, if it belongs on a person. Returns why it was skipped, or { filed, entityId }.
 * `otherId` is the other person's WhatsApp id; `isOutbound` says the member sent it.
 */
export async function fileWhatsAppMessage(db, {
  workspaceId, ownerUserId, accountId, chatId, messageId, otherId, isOutbound, occurredAt, text, raw = null,
}, deps = {}) {
  const log = deps.logActivity ?? logActivity;
  const internal = deps.isEntityInternal ?? isEntityInternal;
  const phone = whatsappPhone(otherId);
  if (!phone) return { skipped: 'no_phone' };
  if (!messageId) return { skipped: 'no_message_id' };
  const entityId = await personByPhone(db, workspaceId, phone);
  if (!entityId) return { skipped: 'no_match' };
  if (await internal(db, workspaceId, entityId)) return { skipped: 'teammate' };
  const at = occurredAt ? new Date(occurredAt).toISOString() : new Date().toISOString();
  await log(db, {
    workspaceId,
    contactId: entityId,
    type: 'whatsapp_message',
    source: WHATSAPP_PROVIDER,
    externalId: `wa_${messageId}`,
    occurredAt: at,
    description: text || (isOutbound ? 'WhatsApp message sent' : 'WhatsApp message received'),
    summary: text || null,
    ownerUserId: ownerUserId ?? null,
    // is_outbound: a message the member sent must never become a fact about the other person.
    rawData: { chat_id: chatId ?? null, message_id: messageId, account_id: accountId ?? null, phone, is_outbound: !!isOutbound, text: text || undefined, ...(raw ? { unipile: raw } : {}) },
  });
  return { filed: true, entityId };
}

/** The member's WhatsApp connection that holds this Unipile account, with its workspace and owner. */
export async function whatsappConnectionByAccount(db, accountId) {
  if (!accountId) return null;
  const { data: provider } = await db.from('workflow_providers').select('id').eq('name', WHATSAPP_PROVIDER).maybeSingle();
  if (!provider) return null;
  const { data, error } = await db.from('workflow_provider_connections')
    .select('id, workspace_id, owner_user_id, encrypted_credentials')
    .eq('provider_id', provider.id).eq('encrypted_credentials->>unipile_account_id', accountId).limit(2);
  if (error) throw error;
  return data?.length === 1 ? data[0] : null;
}

/**
 * Unipile's message_received webhook, for a WhatsApp account. The account says whose it is; the
 * body is believed only after the delivery proved itself (the caller checks the URL's token).
 */
export async function handleWhatsAppWebhook(db, body, deps = {}) {
  const event = body?.event || body?.event_type || '';
  if (event && event !== 'message_received') return { skipped: `event:${event}` };
  if (body?.account_type && String(body.account_type).toUpperCase() !== 'WHATSAPP') return { skipped: 'not_whatsapp' };
  const conn = await (deps.connectionByAccount ?? whatsappConnectionByAccount)(db, body?.account_id);
  if (!conn) return { skipped: 'no_connection' };
  // The URL's token proves which workspace the delivery is for; an account held elsewhere is not filed.
  if (deps.workspaceId && conn.workspace_id !== deps.workspaceId) return { skipped: 'other_workspace' };
  if (!isOneToOneChat(body)) return { skipped: 'group' };
  const self = body.account_info?.user_id ?? null;
  const senderId = body.sender?.attendee_provider_id ?? null;
  const isOutbound = body.is_sender === true || body.is_sender === 1 || (!!self && senderId === self);
  const other = isOutbound
    ? (body.attendees ?? []).find((a) => a?.attendee_provider_id && a.attendee_provider_id !== self && a.attendee_provider_id !== senderId)
    : body.sender;
  const result = await fileWhatsAppMessage(db, {
    workspaceId: conn.workspace_id,
    ownerUserId: conn.owner_user_id,
    accountId: body.account_id,
    chatId: body.chat_id,
    messageId: body.message_id,
    otherId: other?.attendee_provider_id ?? null,
    isOutbound,
    occurredAt: body.timestamp,
    text: whatsappMessageText(body),
  }, deps);
  return { ...result, workspaceId: conn.workspace_id };
}

async function pages(api, path, query, maxPages) {
  const out = [];
  let cursor;
  for (let i = 0; i < maxPages; i++) {
    const page = await api.get(path, { ...query, limit: 250, ...(cursor ? { cursor } : {}) });
    out.push(...(page?.items ?? []));
    cursor = page?.cursor;
    if (!cursor || !(page?.items ?? []).length) break;
  }
  return out;
}

/**
 * The history read when a member connects: the last WHATSAPP_HISTORY_DAYS of their 1:1 chats with
 * people already in the workspace. A chat whose other person matches no one is never opened.
 * Messages are filed by message id, so running it twice files nothing twice.
 */
export async function backfillWhatsApp(db, { workspaceId, ownerUserId, accountId, days = WHATSAPP_HISTORY_DAYS, now = Date.now() }, deps = {}) {
  const api = deps.api ?? unipileApi();
  const after = new Date(now - days * DAY).toISOString();
  const chats = await pages(api, '/chats', { account_id: accountId, account_type: 'WHATSAPP', after }, MAX_CHAT_PAGES);
  const stats = { chats: chats.length, read: 0, filed: 0 };
  for (const chat of chats) {
    if (!isOneToOneChat(chat)) continue;
    const otherId = chat.attendee_provider_id || chat.provider_id;
    const phone = whatsappPhone(otherId);
    if (!phone || !(await personByPhone(db, workspaceId, phone))) continue;
    stats.read += 1;
    const messages = await pages(api, `/chats/${encodeURIComponent(chat.id)}/messages`, { after }, MAX_MESSAGE_PAGES);
    for (const m of messages) {
      const isOutbound = m.is_sender === true || m.is_sender === 1;
      const r = await fileWhatsAppMessage(db, {
        workspaceId, ownerUserId, accountId, chatId: chat.id,
        // Unipile's own message id, the one its webhook sends as message_id, so the two paths dedupe.
        messageId: m.id || m.message_id, otherId, isOutbound,
        occurredAt: m.timestamp, text: whatsappMessageText(m),
      }, deps);
      if (r.filed) stats.filed += 1;
    }
  }
  return stats;
}
