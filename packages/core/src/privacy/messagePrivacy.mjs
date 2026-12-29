// Who may read a message's CONTENT — one rule, for every reader (GET-244).
//
// Root files every email and LinkedIn message a teammate's connected account sees onto the
// person it involves, so the whole team knows the conversation happened. What it SAID belongs to
// the people who were in it. Until this module there were three different rules and a dozen
// readers with none: an owner-only check that open workspaces switched off, an "in touch"
// exception that let anyone who had ever touched an account read every teammate's email with
// it, an admin bypass, a redacted header that still printed the subject, and endpoints that
// returned full bodies with no check at all.
//
// THE RULE. A viewer may read a message's subject, preview and body when:
//   1. no viewer is named — a system job (extraction, scoring, sync) is not a privacy boundary;
//   2. (no longer a pass, 2026-11-17) a row with no owner — a sequencer's or a CRM's log of a rep's email —
//      is still somebody's conversation: it opens to its participants like any other (G14);
//   3. it came from the viewer's own connected account, or the viewer's mailbox holds a copy
//      (raw.mailbox_owner_ids — how a bcc is honoured, since a bcc leaves no header);
//   4. one of the viewer's own addresses is a participant — from, to or cc.
// Everyone else sees that it happened — who, when, which way — and nothing it said. Role does
// not matter: a founder does not read a co-founder's 1:1 with a prospect. A workspace key reads as
// NO_CONTENT_VIEWER, on no message at all, company tooling's included (GET-248). The same predicate is
// enforced in SQL by visible_observations_v2 (migration 2026_09_14_message_privacy.sql); change
// one, change both.

import { getInternalIdentities } from '../db/teamMembers.js';
import { NO_CONTENT_VIEWER } from '../db/readContext.js';
import { privateHiddenIds } from '../policy/visibility.js';
import { filedMeetingRef } from '../services/filedMeetings.mjs';
import { isBusinessFact, shortQuote, quoteLabel, openToWorkspace } from './memoryVisibility.mjs';

/** Interaction types whose content is private to its participants. */
export const PRIVATE_MESSAGE_TYPES = new Set([
  'email_sent', 'email_received', 'email_reply', 'email_replied',
  'linkedin_message', 'linkedin_message_sent', 'linkedin_message_received',
  'linkedin_replied', 'linkedin_reply',
  'linkedin_inmail', 'linkedin_inmail_sent', 'linkedin_inmail_received',
  // A teammate's own Slack DMs (GET-985). Channel messages stay shared: a channel is a room the
  // team was invited into, a DM is somebody's conversation. The snapshot a DM read files as
  // evidence is the same conversation, so it follows the same rule.
  'slack_dm', 'slack_dm_conversation',
  // A teammate's own WhatsApp chats with customers (GET-1354): theirs, like a Slack DM.
  'whatsapp_message',
]);

/** `interaction.email_sent`, `evidence.slack_dm_conversation` or `email_sent` → a private message? */
export function isPrivateMessageType(typeOrProperty) {
  return PRIVATE_MESSAGE_TYPES.has(String(typeOrProperty || '').replace(/^(interaction|evidence)\./, ''));
}

const lower = (v) => (typeof v === 'string' && v.trim() ? v.trim().toLowerCase() : null);
const list = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).map(lower).filter(Boolean);

/** Every address on a message: participants when stored, the legacy from/to/cc otherwise. */
export function messageParticipants(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const p = r.participants && typeof r.participants === 'object' ? r.participants : {};
  return [...new Set([
    ...list(p.from), ...list(p.to), ...list(p.cc),
    ...list(r.from), ...list(r.to), ...list(r.cc),
  ])];
}

/**
 * May this viewer read this message's content?
 * @param {{ owner_user_id?: string|null, raw?: object|null, raw_data?: object|null }} row
 * @param {{ userId: string|null, emails: Set<string> } | null | undefined} viewer
 */
export function canReadMessage(row, viewer) {
  if (!viewer || !viewer.userId) return true;                       // 1. system
  if (viewer.userId === NO_CONTENT_VIEWER) return false;            //    a workspace key
  const owner = row?.owner_user_id ?? null;
  // 2. No owner is no pass (G14): its participants read it, as below.
  if (owner != null && owner === viewer.userId) return true;        // 3. own account
  const raw = row?.raw ?? row?.raw_data ?? null;
  const holders = Array.isArray(raw?.mailbox_owner_ids) ? raw.mailbox_owner_ids : [];
  if (holders.includes(viewer.userId)) return true;                 // 3. a copy in their mailbox
  const emails = viewer.emails instanceof Set ? viewer.emails : new Set(list(viewer.emails));
  if (messageParticipants(raw).some((a) => emails.has(a))) return true; // 4. on the email
  // Account-wide access never overrides a private mailbox. Older copies without
  // a mailbox address (including BCC) stay restricted when the owner has a private box.
  const privacy = viewer.contentOpen?.mailboxes;
  if (privacy && (!row?.property && !row?.activity_type || String(row.property ?? row.activity_type).includes('email'))) {
    if (messageParticipants(raw).some(a => privacy.addresses.has(a))) return false;
    if (raw?.source_mailbox && privacy.addresses.has(lower(raw.source_mailbox))) return false;
    if (!raw?.source_mailbox && [owner, ...holders].some(id => privacy.owners.has(id))) return false;
  }
  return contentOpenOn(viewer, row?.entity_id);                     // 5. the workspace opened content (GET-1254)
}

/**
 * Message content setting (GET-1254). When a workspace sets Message content to "Everyone with
 * account access", a member reads the messages and call transcripts on a COMPANY record (in the
 * CRM, shared, or owned by nobody) as if they were on them. A personal record's content is never
 * opened: its id is in `viewer.contentOpen.personal`. A row whose record we do not know stays
 * closed. A workspace key and the team viewer never carry `contentOpen`.
 */
export function contentOpenOn(viewer, entityId) {
  const open = viewer?.contentOpen;
  if (!open || !entityId || typeof entityId !== 'string') return false;
  return !open.personal.has(entityId);
}

/** The workspace's Message content setting: 'participants' (the default) or 'account'. */
export const MESSAGE_CONTENT_VALUES = ['participants', 'account'];

/** Sent or received, from the type or the payload. */
export function messageDirection(type, raw, summary) {
  const t = String(type || '').replace(/^interaction\./, '');
  if (t.endsWith('_sent')) return 'sent';
  if (t.endsWith('_received')) return 'received';
  const outbound = raw?.is_outbound ?? raw?.is_sender;
  if (typeof outbound === 'boolean') return outbound ? 'sent' : 'received';
  if (/^you:\s*/i.test(summary ?? '')) return 'sent';
  return 'received';
}

/** The label a redacted message shows. Never the subject. */
export function redactedMessageLabel(type, raw, summary) {
  const t = String(type || '').replace(/^(interaction|evidence)\./, '');
  const dir = messageDirection(t, raw, summary);
  if (t.startsWith('slack_')) return `Slack message ${dir}`;
  return t.startsWith('email_') ? `Email ${dir}` : `LinkedIn message ${dir}`;
}

/** What a redacted row keeps of its payload: who was on it and which way it went. */
function redactedRaw(raw) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const p = r.participants && typeof r.participants === 'object' ? r.participants : null;
  return {
    participants: p ?? { from: lower(r.from), to: list(r.to), cc: list(r.cc) },
    is_outbound: typeof r.is_outbound === 'boolean' ? r.is_outbound : undefined,
    redacted: true,
  };
}

/**
 * May this viewer read a MEETING's raw words (GET-286)?
 *
 * A transcript is the most sensitive thing we hold: everything said in a room, including the parts
 * the buyer meant for the person in front of them. The claims drawn OUT of it are the company's —
 * that is the whole point of the product — but the words themselves belong to the people who were
 * in the call, the same way an email's words belong to the people on it.
 *
 * So: the host and anyone the meeting was attributed to (no admin bypass, GET-1143). A meeting
 * nobody has claimed (a company note-taker's call where no attendee holds a seat yet) follows the
 * Raw data setting like every other call (GET-1269): closed on "Participants only", open on
 * "Everyone with access".
 *
 * @param meta   the document's metadata: { owner_user_id, host_email, attendee_emails?, conversation_class?,
 *               visibility?, card? } — `card` is the call's conversation card { call_type, relationship,
 *               memory_visibility } (loadConversationCards), for its class when the notes carry none
 * @param viewer { userId, emails: Set<string>, isAdmin }
 * @param open   the workspace's open_account_visibility
 */
export function canReadMeetingRaw(meta, viewer, { open = false, entityId = null } = {}) {
  if (!viewer || !viewer.userId) return true;                       // a system job
  if (viewer.userId === NO_CONTENT_VIEWER) return false;            // a workspace key, whatever its scope
  // Message content opened to the account (GET-1254): a call on a company record, unless the call
  // itself was personal (GET-1174), and only a call that is the workspace's (GET-1435): business, a
  // partner call where the workspace counts those as business, or one its owner shared. A partner,
  // internal or personal call, or one we cannot class, stays with the people on it.
  if (meta?.visibility !== 'personal' && contentOpenOn(viewer, entityId) && callOpenToWorkspace(meta, viewer)) return true;
  // No admin bypass (GET-1143): a meeting someone owns is theirs, a founder's included.
  const m = meta && typeof meta === 'object' ? meta : {};
  if (m.owner_user_id && m.owner_user_id === viewer.userId) return true;
  const emails = viewer.emails instanceof Set ? viewer.emails : new Set(viewer.emails ?? []);
  const was = (v) => typeof v === 'string' && emails.has(v.trim().toLowerCase());
  if (was(m.host_email)) return true;
  if (Array.isArray(m.attendee_emails) && m.attendee_emails.some(was)) return true;
  // Share meetings (GET-1390): its owner opened their business meetings to everyone in the workspace.
  // Never a call that was not business, nor one kept private on its card.
  if (sharedBusinessMeeting(m, viewer)) return true;
  // A call nobody owns follows the Raw data setting (GET-1269), not the Accounts dial: on
  // "Participants only" its words stay with the people who were on it, and "Everyone with access"
  // already opened it above. `open` is kept in the signature for callers; it no longer opens raw.
  void open;
  return false;
}

/**
 * Is this call the workspace's under the Message content setting (GET-1435)? Its class from its notes'
 * stamp, else its card; the workspace's "Partner calls count as business" rides on the viewer's
 * contentOpen. The same rule as the conversations list (openToWorkspace). Pure.
 */
function callOpenToWorkspace(meta, viewer) {
  const m = meta && typeof meta === 'object' ? meta : {};
  return openToWorkspace(m.card ?? null, m, { partnerIsBusiness: viewer?.contentOpen?.partnerIsBusiness === true });
}

/**
 * A business meeting whose owner turned Share meetings on (GET-1390). `viewer.sharedMeetingOwners` is
 * who has; a call carries its class in its notes' metadata (conversation_class). Pure.
 */
export function sharedBusinessMeeting(meta, viewer) {
  const owner = meta?.owner_user_id ?? null;
  return !!owner && meta?.visibility !== 'personal' && meta?.conversation_class === 'business'
    && viewer?.sharedMeetingOwners instanceof Set && viewer.sharedMeetingOwners.has(owner);
}

/** The members who turned Share meetings on. Empty when the column is missing or the read fails. */
export async function loadSharedMeetingOwners(supabase, workspaceId) {
  try {
    if (typeof supabase?.from !== 'function') return new Set();
    const { data, error } = await supabase.from('workspace_members').select('user_id').eq('workspace_id', workspaceId).eq('share_meetings', true);
    return error ? new Set() : new Set((data ?? []).map(r => r.user_id).filter(Boolean));
  } catch {
    return new Set();
  }
}

/** An observation-shaped row ({ property, value, raw, owner_user_id }) the viewer may see. */
export function redactObservationForViewer(o, viewer) {
  if (!o || !isPrivateMessageType(o.property) || canReadMessage(o, viewer)) return o;
  const label = redactedMessageLabel(o.property, o.raw, o.value?.summary);
  return {
    ...o,
    value: { description: label, summary: null },
    ...(o.raw !== undefined ? { raw: redactedRaw(o.raw) } : {}),
    redacted: true,
  };
}

/** An activity-shaped row ({ activity_type, description, summary, raw_data }) the viewer may see. */
export function redactActivityForViewer(a, viewer) {
  if (!a || !isPrivateMessageType(a.activity_type) || canReadMessage(a, viewer)) return a;
  return {
    ...a,
    description: redactedMessageLabel(a.activity_type, a.raw_data, a.summary),
    summary: null,
    raw_data: redactedRaw(a.raw_data),
    redacted: true,
  };
}

export function applyMessagePrivacyToActivities(rows, viewer) {
  if (!viewer || !viewer.userId) return rows;
  return (rows || []).map((a) => redactActivityForViewer(a, viewer));
}

/**
 * Redact message rows fetched by a reader that could not select the payload (a semantic RPC, a
 * narrow column list): loads owner + raw for the message rows only, then applies the rule.
 * Rows keep their shape; a redacted row gets a labelled `value`, a stripped `raw`, `redacted`.
 */
export async function redactObservationRowsForViewer(supabase, workspaceId, rows, viewer) {
  if (!viewer || !viewer.userId || !rows?.length) return rows;
  rows = await redactMeetingRowsForViewer(supabase, workspaceId, rows, viewer);
  const need = rows.filter((r) => isPrivateMessageType(r.property) && (r.raw === undefined || r.owner_user_id === undefined)).map((r) => r.id);
  const extra = new Map();
  for (let i = 0; i < need.length; i += 200) {
    const { data } = await supabase.from('observations').select('id, owner_user_id, raw')
      .eq('workspace_id', workspaceId).in('id', need.slice(i, i + 200));
    for (const d of data || []) extra.set(d.id, d);
  }
  return rows.map((r) => {
    if (!isPrivateMessageType(r.property)) return r;
    const e = extra.get(r.id);
    const full = e ? { ...r, owner_user_id: e.owner_user_id, raw: e.raw } : r;
    // A message whose owner we could not load is treated as private, never as shared.
    if (full.owner_user_id === undefined) return redactObservationForViewer({ ...full, owner_user_id: '__unknown__' }, viewer);
    const out = redactObservationForViewer(full, viewer);
    return out.redacted ? out : r;
  });
}

// ── The viewer ──────────────────────────────────────────────────────────────
// A viewer's addresses: their login email and every mailbox they connected. Cached briefly — a
// page load reads several surfaces, and a newly connected mailbox shows up within a minute.
const viewerCache = new Map();
const VIEWER_TTL_MS = 60_000;

/**
 * The message viewer for a member, or null for a system caller (no user id).
 * @returns {Promise<{ userId: string, emails: Set<string> } | null>}
 */
export async function loadMessageViewer(supabase, workspaceId, userId) {
  if (!userId) return null;
  const key = `${workspaceId}|${userId}`;
  const hit = viewerCache.get(key);
  if (hit && Date.now() - hit.at < VIEWER_TTL_MS) return hit.viewer;
  const emails = new Set();
  try {
    for (const idy of await getInternalIdentities(supabase, workspaceId)) {
      if (idy.kind === 'email' && idy.ownerUserId === userId && idy.value) emails.add(String(idy.value).trim().toLowerCase());
    }
  } catch { /* no addresses → they read only what their own account filed; never more */ }
  const viewer = { userId, emails };
  if (userId !== NO_CONTENT_VIEWER) {
    const contentOpen = await loadContentOpen(supabase, workspaceId);
    if (contentOpen) viewer.contentOpen = contentOpen;
    viewer.sharedMeetingOwners = await loadSharedMeetingOwners(supabase, workspaceId);
  }
  viewerCache.set(key, { at: Date.now(), viewer });
  return viewer;
}

/**
 * The Message content setting, read for a viewer (GET-1254). null unless the workspace opened content
 * to the account, and null on any failed read: a setting we cannot read, or a personal-records list we
 * cannot load, keeps content with its participants.
 */
async function loadContentOpen(supabase, workspaceId) {
  try {
    if (typeof supabase?.from !== 'function') return null;
    const { data, error } = await supabase.from('workspaces')
      .select('message_content_visibility').eq('id', workspaceId).maybeSingle();
    if (error || data?.message_content_visibility !== 'account') return null;
    // Every personal record, whoever it belongs to: read as the team (no viewer).
    const { ids } = await privateHiddenIds(supabase, workspaceId, null);
    // Plus the personal contacts a CRM record made visible (2026-11-17): a free-mail person who sits
    // in HubSpot is shown with their CRM fields, but the CRM link does not open their conversations.
    // A list we cannot read keeps content with its participants (the catch below).
    const crmPersonal = await crmPersonalContactIds(supabase, workspaceId);
    // "Partner calls count as business" decides whether a partner call's words open too (GET-1435).
    // A setting we cannot read counts them as private.
    let partnerIsBusiness = false;
    try {
      const { data: w, error: e } = await supabase.from('workspaces').select('partner_calls_business').eq('id', workspaceId).maybeSingle();
      partnerIsBusiness = !e && w?.partner_calls_business === true;
    } catch { /* counted as private */ }
    const members = await supabase.from('workspace_members').select('user_id,personal_mailboxes').eq('workspace_id', workspaceId);
    if (members.error || !members.data) return null;
    const mailboxes = { owners: new Set(), addresses: new Set() };
    for (const m of members.data) {
      if (!m.personal_mailboxes?.length) continue;
      mailboxes.owners.add(m.user_id);
      for (const address of m.personal_mailboxes) mailboxes.addresses.add(lower(address));
    }
    return { mailboxes, personal: crmPersonal.size ? new Set([...ids, ...crmPersonal]) : ids, partnerIsBusiness };
  } catch {
    return null;
  }
}

/**
 * People whose record is visible only because a CRM holds them, and whose every address is free mail
 * (gmail, outlook, …) — personal contacts by the GET-1346 rule, not shared by hand or by it
 * (crm_personal_contact_ids, migration 2026_11_19_hubspot_verdict_sync.sql). Their CRM fields are the
 * team's; their conversations are not opened by the workspace's Message content setting.
 * Throws on a failed read, so the caller keeps content closed rather than guessing.
 * @returns {Promise<Set<string>>}
 */
export async function crmPersonalContactIds(supabase, workspaceId) {
  const out = new Set();
  if (typeof supabase?.rpc !== 'function') return out;
  const PAGE = 1000;
  for (let from = 0; ; from += PAGE) {
    const call = supabase.rpc('crm_personal_contact_ids', { p_workspace: workspaceId });
    const paged = typeof call?.range === 'function';
    const { data, error } = await (paged ? call.range(from, from + PAGE - 1) : call);
    if (error) throw new Error(`crm personal contacts: ${error.message ?? 'read failed'}`);
    const rows = Array.isArray(data) ? data : [];
    for (const r of rows) if (r?.entity_id) out.add(String(r.entity_id));
    if (!paged || rows.length < PAGE) break;
  }
  return out;
}

/** Forget cached viewers for a workspace, after its Message content setting changes. */
export function forgetMessageViewers(workspaceId) {
  for (const k of viewerCache.keys()) if (!workspaceId || k.startsWith(`${workspaceId}|`)) viewerCache.delete(k);
}

/** The viewer for a ReadContext — null (system) when the context names no member. */
export function messageViewerForContext(supabase, ctx) {
  return ctx?.viewerUserId ? loadMessageViewer(supabase, ctx.workspaceId, ctx.viewerUserId) : Promise.resolve(null);
}

// ── What was DERIVED from a message (GET-253, GET-985) ──────────────────────
// A fact, an action item or a reply disposition pulled out of a private message (an email, a
// LinkedIn message, a Slack DM) is the TEAM's: everyone sees the fact, health and automations count
// it, so nobody acts on an account as if a teammate's live conversation did not exist. What the
// message SAID stays with the people in it: the verbatim quote a fact carries is shown only to a
// member who may read at least one message it came from; everyone else gets the fact with
// `quote_private: true` and no quote (a founder decision, 2026-10-21, superseding GET-253's
// "facts follow the email"). Superseded in part by the quote rule (Bennet, 2026-11-17): a fact from a
// BUSINESS conversation keeps one short quote (about 25 words) with its source label for everyone who
// sees the fact; a fact from any other conversation keeps none. The check follows the pointer to the source AT READ TIME rather than
// copying an access list onto the fact, because a teammate's mailbox copy is merged onto the
// message after the fact was extracted (addMailboxCopy) and a copied list would go stale.

/**
 * The viewer an aggregate is written for: the whole team. It reads shared material only — a
 * summary, a coaching note, a graph label is shown to everyone, so what goes into it must be
 * readable by everyone. canReadMessage passes no message to it, owned or not (G14).
 */
export const TEAM_VIEWER = Object.freeze({ userId: '__team__', emails: new Set() });

/** Signal types that name a message as the source, for a fact whose source row is gone. */
const MESSAGE_SIGNAL_RE = /^(email_|linkedin_|slack_dm|whatsapp_|conversation_thread$|reply$|positive_reply$|email$|linkedin$)/;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The observations a derived row points back to, from any of the shapes readers hold: a claim row
 * ({ value, supporting_observation_ids }), a Note ({ metadata, supporting_observation_ids }), an
 * action item value ({ source_id, source_type }).
 * @returns {{ ids: string[], messageHint: boolean }}
 */
export function derivedSources(row) {
  const r = row && typeof row === 'object' ? row : {};
  const v = r.value && typeof r.value === 'object' ? r.value : {};
  const meta = (r.metadata && typeof r.metadata === 'object') ? r.metadata
    : (v.metadata && typeof v.metadata === 'object') ? v.metadata : {};
  const ids = [
    ...(Array.isArray(r.supporting_observation_ids) ? r.supporting_observation_ids : []),
    ...(Array.isArray(meta.source_observation_ids) ? meta.source_observation_ids : []),
    meta.source_activity_id, v.source_id, r.source_id,
  ].filter((x) => typeof x === 'string' && UUID_RE.test(x));
  const hint = [meta.signal_type, v.source_type, r.source_type]
    .some((t) => typeof t === 'string' && MESSAGE_SIGNAL_RE.test(t));
  // A fact read out of a call by engine v2 names its call by ref, not by observation id (GET-1269).
  // Internal meeting tasks store the call ref in value.source_id (GET-1943).
  const ref = [meta.source_ref, v.source_ref, r.source_ref, v.source_id, r.source_id].find((x) => typeof x === 'string' && isMeetingRef(x)) ?? null;
  const owner = [meta.owner_user_id, v.owner_user_id].find((x) => typeof x === 'string' && x) ?? null;
  return { ids: [...new Set(ids)], messageHint: hint, meetingRef: ref, meetingOwner: owner };
}

/**
 * The call a `interaction.meeting_held` row belongs to, as `source://<tool>/<id>`: from its external
 * id (`ff_<id>_<contact>`, `wispr_<id>_<contact>`, …), else the note id Fellow stores. Null when
 * neither says. Pure.
 */
export function meetingRowRef(row) {
  const r = row && typeof row === 'object' ? row : {};
  const fromKey = r.external_id ? filedMeetingRef({ source: r.source, external_id: r.external_id }) : null;
  if (fromKey) return fromKey;
  return r.source && r.note_id != null && r.note_id !== '' ? `source://${r.source}/${r.note_id}` : null;
}

/** Note-taker and call tools whose `source://<tool>/<id>` names a call (its words are raw). */
export const MEETING_TOOLS = new Set(['fireflies', 'fathom', 'granola', 'wispr', 'fellow', 'recall', 'gong', 'zoom', 'google_meet', 'meeting',
  'otter', 'avoma', 'tldv', 'chorus', 'meet']);

/** `source://wispr/abc` → is it a call? */
export function isMeetingRef(ref) {
  const m = /^source:\/\/([a-z0-9_-]+)\//i.exec(String(ref || ''));
  return !!m && MEETING_TOOLS.has(m[1].toLowerCase());
}

/**
 * Load the message rows behind derived rows: id → { property, owner_user_id, raw } for every source
 * that is a message (other observations are dropped — they carry no privacy). `found` holds every
 * id that exists at all, so a source that was deleted can be told apart from one that isn't a message.
 */
export async function loadDerivedSources(supabase, workspaceId, rows) {
  const ids = [...new Set((rows || []).flatMap((r) => derivedSources(r).ids))];
  const messages = new Map();
  const found = new Set();
  // Calls behind derived rows (GET-1269): observation id → { ref, owner_user_id }, and
  // ref → the call's own access metadata (owner, host, attendees, personal), from its notes.
  const meetingObs = new Map();
  const meetings = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('observations')
      .select('id, property, source, external_id, owner_user_id, note_id:raw->note_id, mailbox_owner_ids:raw->mailbox_owner_ids, participants:raw->participants, from:raw->from, to:raw->to, cc:raw->cc')
      .eq('workspace_id', workspaceId).in('id', ids.slice(i, i + 200));
    // A lookup that failed must not read as "no private sources": mark every id unknown.
    if (error) return { messages, found, meetingObs, meetings, failed: true };
    for (const d of data || []) {
      // An action item's claim points at its own action_item.* observation — a pointer to the
      // derived row, not evidence. Only the message it names (value.source_id) decides.
      if (isDerivedProperty(d.property)) continue;
      found.add(d.id);
      if (d.property === 'interaction.meeting_held') {
        const ref = meetingRowRef(d);
        meetingObs.set(d.id, { ref, owner_user_id: d.owner_user_id ?? null });
        continue;
      }
      if (!isPrivateMessageType(d.property)) continue;
      messages.set(d.id, {
        property: d.property, owner_user_id: d.owner_user_id,
        raw: { mailbox_owner_ids: d.mailbox_owner_ids, participants: d.participants, from: d.from, to: d.to, cc: d.cc },
      });
    }
  }
  const refs = [...new Set([
    ...(rows || []).map((r) => derivedSources(r).meetingRef),
    ...[...meetingObs.values()].map((m) => m.ref),
  ].filter(Boolean))];
  for (let i = 0; i < refs.length; i += 100) {
    // Matches claims_note_source_ref_like_idx (GET-1269): live note claims only.
    const { data, error } = await supabase.from('claims')
      .select('value')
      .eq('workspace_id', workspaceId).like('property', 'note.%').is('invalid_at', null)
      .in('value->metadata->>source_ref', refs.slice(i, i + 100));
    // A call whose access we could not load stays with its owner and attendees: closed.
    if (error) return { messages, found, meetingObs, meetings, failed: true };
    for (const c of data || []) {
      const m = c?.value?.metadata;
      if (!m || typeof m !== 'object' || !m.source_ref || !['meeting_notes', 'transcript'].includes(m.doc_type)) continue;
      const prev = meetings.get(m.source_ref) ?? { owner_user_id: null, host_email: null, attendee_emails: [], visibility: null, conversation_class: null };
      meetings.set(m.source_ref, {
        conversation_class: prev.conversation_class ?? m.conversation_class ?? null,
        owner_user_id: prev.owner_user_id ?? m.owner_user_id ?? null,
        host_email: prev.host_email ?? m.host_email ?? null,
        attendee_emails: [...new Set([...prev.attendee_emails, ...(Array.isArray(m.attendee_emails) ? m.attendee_emails : [])])],
        visibility: prev.visibility === 'personal' || m.visibility === 'personal' ? 'personal' : (prev.visibility ?? m.visibility ?? null),
      });
    }
  }
  // The call's card gives its class when its notes carry no stamp, and its Keep private / Share memory
  // choice (GET-1435). A card we cannot load leaves the stamp alone to decide: unknown stays closed.
  const cards = await loadConversationCards(supabase, workspaceId, refs).catch(() => new Map());
  for (const [ref, card] of cards) {
    const prev = meetings.get(ref) ?? { owner_user_id: null, host_email: null, attendee_emails: [], visibility: null, conversation_class: null };
    meetings.set(ref, { ...prev, owner_user_id: prev.owner_user_id ?? card.owner_user_id ?? null, card });
  }
  return { messages, found, meetingObs, meetings, failed: false };
}

/**
 * The conversation card of each call, by ref: { call_type, relationship, memory_visibility,
 * owner_user_id }. What canReadMeetingRaw reads as `meta.card` for the call's class (GET-1435).
 * Throws on a failed read; a ref with no card is absent.
 * @returns {Promise<Map<string, { call_type: string|null, relationship: string|null, memory_visibility: string|null, owner_user_id: string|null }>>}
 */
export async function loadConversationCards(supabase, workspaceId, refs) {
  const out = new Map();
  const list = [...new Set((refs ?? []).filter((r) => typeof r === 'string' && r))];
  for (let i = 0; i < list.length; i += 100) {
    const { data, error } = await supabase.from('conversations')
      .select('ref, call_type, relationship, memory_visibility, owner_user_id')
      .eq('workspace_id', workspaceId).in('ref', list.slice(i, i + 100));
    if (error) throw new Error(error.message ?? String(error));
    for (const c of data ?? []) {
      out.set(c.ref, { call_type: c.call_type ?? null, relationship: c.relationship ?? null, memory_visibility: c.memory_visibility ?? null, owner_user_id: c.owner_user_id ?? null });
    }
  }
  return out;
}

/**
 * May this viewer read a derived row's WORDING (its quotes), given its loaded sources? The fact
 * itself is shared either way (GET-985).
 *   - system viewer → yes;
 *   - any source that is neither a private message nor a call (a CRM row) → yes, it is shared evidence;
 *   - a call (by observation or by source_ref) → as its transcript: owner, host, attendees, or the
 *     Raw data setting (GET-1269);
 *   - any readable message source → yes;
 *   - a source we could not find, on a row that says it came from a message → no (a deleted
 *     message is still somebody's message; this fails closed like an unknown owner does).
 */
export function canReadDerived(row, sources, viewer) {
  if (!viewer || !viewer.userId) return true;
  // The team viewer (summaries, coaching, objections, win-loss) used to read call quotes as the system.
  // The quote rule (2026-11-17) decides it: a call's words go to the people on it; everyone else, the
  // team's aggregates included, gets a short quote from a business conversation (filterDerivedForViewer).
  const callsAsSystem = false;
  const { ids, messageHint, meetingRef, meetingOwner } = derivedSources(row);
  if (!ids.length && !meetingRef) return !messageHint;
  if (sources?.failed) return false;
  const entityId = row?.entity_id ?? null;
  // A call's words follow the call (GET-1269): its owner, host and attendees, or the Raw data
  // setting when the workspace opened it. Its notes say who was on it; without them, the owner.
  const callReadable = (ref, owner) => {
    if (callsAsSystem) return true;
    const meta = (ref && sources.meetings?.get(ref)) || {};
    return canReadMeetingRaw({ ...meta, owner_user_id: meta.owner_user_id ?? owner ?? null }, viewer, { entityId });
  };
  let sawPrivate = false;
  for (const id of ids) {
    const msg = sources.messages.get(id);
    if (msg) { sawPrivate = true; if (canReadMessage(msg, viewer)) return true; continue; }
    const call = sources.meetingObs?.get(id);
    if (call) { sawPrivate = true; if (callReadable(call.ref, call.owner_user_id)) return true; continue; }
    if (sources.found.has(id)) return true;          // a source that is neither a message nor a call: shared
  }
  if (meetingRef) { sawPrivate = true; if (callReadable(meetingRef, meetingOwner)) return true; }
  // Only messages and calls the viewer can't read, or ids that no longer exist.
  return sawPrivate ? false : !messageHint;
}

/** Is this a row whose content may come from a message? note.*, action_item.*, reply_signal. */
export function isDerivedProperty(property) {
  const p = String(property || '');
  return p.startsWith('note.') || p.startsWith('action_item.') || p === 'reply_signal';
}

// The fields a derived row copies verbatim out of its source message. Everything else on it (the
// title, the fact, who asked, the due date) is the team's.
const QUOTE_FIELDS = ['quote', 'accepted_quote', 'evidence_quote', 'source_quote', 'excerpt', 'snippet'];
const stripQuotes = (o) => {
  if (!o || typeof o !== 'object' || Array.isArray(o)) return o;
  let out = o;
  for (const k of QUOTE_FIELDS) if (out[k] != null) { if (out === o) out = { ...o }; out[k] = null; }
  return out;
};

/**
 * A derived row as a viewer who may not read its source sees it: the fact, without the words it
 * was lifted from. Quotes live on the row, its value, its metadata and its value's metadata.
 */
export function redactDerivedText(row) {
  if (!row || typeof row !== 'object') return row;
  const out = { ...stripQuotes(row), quote_private: true };
  if (row.metadata && typeof row.metadata === 'object') out.metadata = stripQuotes(row.metadata);
  if (row.value && typeof row.value === 'object' && !Array.isArray(row.value)) {
    const v = stripQuotes(row.value);
    out.value = v.metadata && typeof v.metadata === 'object' ? { ...v, metadata: stripQuotes(v.metadata) } : v;
  }
  return out;
}

/**
 * Every derived row, with its quotes removed where this viewer may not read the message it came
 * from (GET-985). Rows that aren't derived (a claim like `name`, a document with doc_type) pass
 * through untouched; pass `isDerived` to change which rows are judged. The array keeps its order
 * and length: facts are shared, only their wording is private.
 */
export async function filterDerivedForViewer(supabase, workspaceId, rows, viewer, { isDerived } = {}) {
  if (!viewer || !viewer.userId || !rows?.length) return rows || [];
  const judged = isDerived ?? ((r) => (r.property ? isDerivedProperty(r.property) : true) && !(r.metadata?.doc_type ?? r.value?.metadata?.doc_type));
  const targets = rows.filter(judged);
  if (!targets.length) return rows;
  const sources = await loadDerivedSources(supabase, workspaceId, targets);
  const wordingHidden = new Set(targets.filter((r) => !canReadDerived(r, sources, viewer)));
  // The quote rule (2026-11-17): a fact from a business conversation keeps one short quote with its
  // label for a reader who may not open the source; any other keeps none.
  return wordingHidden.size ? rows.map((r) => (!wordingHidden.has(r) ? r : isBusinessFact(rowMeta(r)) ? shortenDerivedText(r) : redactDerivedText(r))) : rows;
}

const rowMeta = (row) => (row?.metadata && typeof row.metadata === 'object') ? row.metadata
  : (row?.value?.metadata && typeof row.value.metadata === 'object') ? row.value.metadata : {};

/**
 * A derived row from a business conversation, for a reader who may not open its source: its quote cut
 * to about 25 words, with the label that says where it came from ("Dana Whitlock, call, 4 Nov"). The
 * other verbatim fields (excerpts, snippets) are dropped. Pure.
 */
export function shortenDerivedText(row) {
  if (!row || typeof row !== 'object') return row;
  const meta = rowMeta(row);
  const quote = meta.quote ?? row.value?.quote ?? row.quote ?? null;
  const out = redactDerivedText(row);
  delete out.quote_private;
  if (!quote) return { ...out, quote_private: true };
  const short = shortQuote(quote);
  const label = quoteLabel({ metadata: meta, said_at: row.valid_from ?? row.said_at ?? row.saidAt ?? null });
  const put = (o) => (o && typeof o === 'object' ? { ...o, quote: short, quote_label: label } : o);
  if (out.value && typeof out.value === 'object' && out.value.metadata) out.value = { ...out.value, metadata: put(out.value.metadata) };
  else if (out.metadata) out.metadata = put(out.metadata);
  else return { ...put(out), quote_short: true };
  return { ...out, quote_short: true };
}

/** The viewer derived rows are judged for, from a ReadContext: team-only, a member, or system. */
export function derivedViewerForContext(supabase, ctx) {
  if (ctx?.teamOnly) return Promise.resolve(TEAM_VIEWER);
  return messageViewerForContext(supabase, ctx);
}

/**
 * Rows that cite a claim by id (a graph edge's `source_memory_id`, a concept's `claim_ids`): keep
 * those whose cited claims this viewer may see. Since facts are the team's (GET-985) that is every
 * claim that still exists; a failed lookup still fails closed. `claimIdsOf` returns the ids a row cites.
 */
export async function filterByCitedClaimsForViewer(supabase, workspaceId, rows, viewer, claimIdsOf) {
  if (!viewer || !viewer.userId || !rows?.length) return rows || [];
  const ids = [...new Set(rows.flatMap((r) => (claimIdsOf(r) || []).filter((x) => typeof x === 'string' && UUID_RE.test(x))))];
  if (!ids.length) return rows;
  const claims = [];
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('claims').select('id, property, value, supporting_observation_ids')
      .eq('workspace_id', workspaceId).in('id', ids.slice(i, i + 200));
    if (error) return rows.filter((r) => !(claimIdsOf(r) || []).length);   // fail closed
    claims.push(...(data || []));
  }
  const visible = new Set((await filterDerivedForViewer(supabase, workspaceId, claims, viewer)).map((c) => c.id));
  const known = new Set(claims.map((c) => c.id));
  return rows.filter((r) => {
    const cited = (claimIdsOf(r) || []).filter((x) => typeof x === 'string' && UUID_RE.test(x));
    // A claim that no longer exists cites nothing private any more.
    return !cited.length || cited.some((id) => visible.has(id) || !known.has(id));
  });
}

/**
 * Who a derived row is for, as a comparable key: 'team' when no private message backs it, else the
 * members whose mailboxes hold its source messages. Two facts merge (one supersedes or swallows the
 * other) only when their keys match — otherwise a fact from a private email could retire the team's
 * copy, or a shared fact could stand in for a private one and leak its wording (GET-253).
 */
export function derivedAudienceKey(row, sources) {
  const { ids, messageHint } = derivedSources(row);
  const holders = new Set();
  const addresses = new Set();
  let sawMessage = false;
  for (const id of ids) {
    const msg = sources?.messages?.get(id);
    if (!msg) { if (sources?.found?.has(id)) return 'team'; continue; }
    sawMessage = true;
    if (msg.owner_user_id == null) return 'team';
    holders.add(msg.owner_user_id);
    for (const h of Array.isArray(msg.raw?.mailbox_owner_ids) ? msg.raw.mailbox_owner_ids : []) holders.add(h);
    for (const a of messageParticipants(msg.raw)) addresses.add(a);
  }
  if (!sawMessage) return messageHint && ids.length ? 'unknown' : 'team';
  return `msg:${[...holders].sort().join(',')}|${[...addresses].sort().join(',')}`;
}

// ── Words cited by ref (GET-1269) ───────────────────────────────────────────
// A page's sources and an insight carry a quote and the `source://<tool>/<id>` it came from, not
// an observation id. Whether the viewer may read that quote is whether they may read the source:
// a call by the call's rule, an email thread by its messages, a Slack or LinkedIn conversation
// closed to all but the system, and anything else (a CRM row, a calendar event, the web) shared.

const MESSAGE_REF_TOOLS = new Set(['gmail', 'outlook', 'linkedin', 'slack_dm', 'whatsapp']);

/**
 * The refs, of those given, whose quoted words this viewer may read. Fails closed: a lookup that
 * errors returns only the refs that need no lookup. `entityOf(ref)` names the record the source is
 * on, for the Raw data setting's "Everyone with access".
 * @returns {Promise<Set<string>>}
 */
export async function readableSourceRefs(supabase, workspaceId, refs, viewer, { entityOf = () => null, ownerOf = () => null } = {}) {
  const all = [...new Set((refs || []).filter((r) => typeof r === 'string' && r))];
  if (!viewer || !viewer.userId) return new Set(all);
  const out = new Set();
  const tool = (ref) => /^source:\/\/([a-z0-9_-]+)\//i.exec(ref)?.[1]?.toLowerCase() ?? null;

  const calls = all.filter(isMeetingRef);
  if (calls.length) {
    const rows = calls.map((ref) => ({ entity_id: entityOf(ref), value: { metadata: { source_ref: ref, owner_user_id: ownerOf(ref) } } }));
    const sources = await loadDerivedSources(supabase, workspaceId, rows);
    rows.forEach((row, i) => { if (canReadDerived(row, sources, viewer)) out.add(calls[i]); });
  }

  const threads = all.filter((ref) => tool(ref) === 'gmail' || tool(ref) === 'outlook');
  const threadId = (ref) => ref.split('/').slice(3).join('/');
  for (let i = 0; i < threads.length; i += 100) {
    const chunk = threads.slice(i, i + 100);
    const { data, error } = await supabase.from('observations')
      .select('id, property, owner_user_id, entity_id, thread_id:raw->>thread_id, mailbox_owner_ids:raw->mailbox_owner_ids, participants:raw->participants, from:raw->from, to:raw->to, cc:raw->cc')
      // Matches observations_email_thread_id_idx (GET-1269).
      .eq('workspace_id', workspaceId).in('property', ['interaction.email_sent', 'interaction.email_received'])
      .in('raw->>thread_id', chunk.map(threadId));
    if (error) break;                                                // closed
    for (const d of data || []) {
      if (!isPrivateMessageType(d.property)) continue;
      const msg = { owner_user_id: d.owner_user_id, entity_id: d.entity_id,
        raw: { mailbox_owner_ids: d.mailbox_owner_ids, participants: d.participants, from: d.from, to: d.to, cc: d.cc } };
      if (canReadMessage(msg, viewer)) {
        const ref = chunk.find((r) => threadId(r) === d.thread_id);
        if (ref) out.add(ref);
      }
    }
  }

  for (const ref of all) {
    const t = tool(ref);
    if (!t || isMeetingRef(ref) || MESSAGE_REF_TOOLS.has(t) || t.startsWith('slack')) continue;
    out.add(ref);                                                    // not a conversation: shared
  }
  return out;
}

/**
 * Items carrying `quote` / `speaker` and a ref, with the words removed where the viewer may not
 * read the source. Order and length kept; the item itself is the team's.
 */
export async function redactQuotesByRef(supabase, workspaceId, items, viewer, { refOf = (x) => x.ref ?? x.source_ref, entityOf } = {}) {
  if (!viewer || !viewer.userId || !items?.length) return items || [];
  const withWords = items.filter((x) => x && (x.quote != null || x.speaker != null));
  if (!withWords.length) return items;
  const readable = await readableSourceRefs(supabase, workspaceId, withWords.map(refOf), viewer, { entityOf });
  return items.map((x) => (x && (x.quote != null || x.speaker != null) && !readable.has(refOf(x))
    ? { ...x, quote: null, speaker: null, quote_private: true } : x));
}

/**
 * Meeting rows (`interaction.meeting_held`) the viewer may not read, with what was said taken out
 * (GET-1269): the row keeps that a meeting happened and its title, and loses its summary (the
 * note-taker's, or up to 12k characters of transcript) and its payload. Loads what a narrow select
 * left out; a row it can't place is closed.
 */
export async function redactMeetingRowsForViewer(supabase, workspaceId, rows, viewer) {
  if (!viewer || !viewer.userId || !rows?.length) return rows;
  const meetings = rows.filter((r) => r?.property === 'interaction.meeting_held');
  if (!meetings.length) return rows;
  const need = meetings.filter((r) => r.source === undefined || r.external_id === undefined || r.owner_user_id === undefined).map((r) => r.id);
  const extra = new Map();
  for (let i = 0; i < need.length; i += 200) {
    const { data, error } = await supabase.from('observations').select('id, source, external_id, owner_user_id, entity_id, note_id:raw->note_id')
      .eq('workspace_id', workspaceId).in('id', need.slice(i, i + 200));
    if (error) break;
    for (const d of data || []) extra.set(d.id, d);
  }
  const placed = new Map();
  for (const r of meetings) {
    const e = extra.get(r.id) ?? {};
    const ref = meetingRowRef({ source: r.source ?? e.source, external_id: r.external_id ?? e.external_id, note_id: r.raw?.note_id ?? e.note_id });
    const owner = r.owner_user_id !== undefined ? r.owner_user_id : e.owner_user_id;
    if (ref && owner !== undefined) placed.set(r.id, { ref, owner, entity: r.entity_id ?? e.entity_id ?? null });
  }
  const byRef = new Map([...placed.values()].map((p) => [p.ref, p]));
  const readable = await readableSourceRefs(supabase, workspaceId, [...byRef.keys()], viewer, {
    entityOf: (ref) => byRef.get(ref)?.entity ?? null, ownerOf: (ref) => byRef.get(ref)?.owner ?? null,
  });
  return rows.map((r) => {
    if (r?.property !== 'interaction.meeting_held') return r;
    const p = placed.get(r.id);
    if (p && readable.has(p.ref)) return r;
    const v = r.value && typeof r.value === 'object' ? r.value : {};
    return {
      ...r,
      value: { description: v.description ?? 'Meeting', summary: null },
      ...(r.raw !== undefined ? { raw: { title: r.raw?.title ?? null, redacted: true } } : {}),
      redacted: true,
    };
  });
}
