// The Meetings page (GET-1092). Pure: what the route reads goes in, rows and one call's detail come
// out, so the rules can be tested without auth or a database.
//
// A call lives as meeting_notes claims, one per attendee, under the recording's source_ref. Two
// note-takers on one call are two refs: they fold on the pipeline's own rule (a shared person within
// sameMeetingAlreadyLogged's three hours, different recorders, as listInternalMeetings folds them).
//
// WHO SEES WHAT. A customer call's row follows the account dial: an open workspace lists it for every
// member, a closed one for those whose book holds the account, plus anyone who was on it. The words
// follow canReadMeetingRaw (GET-286) whatever the dial: the host, the attendees, admins. An internal
// call has no account to follow, so its row is the words' rule too. The content is read per claim and
// only after that check, so a transcript a viewer may not read never leaves the database.
//
// A SHARE (GET-1123) gives one teammate what the sharer can read of one call: the row and the words of
// those recordings. Only people with their own access share, so a share can't be passed on.

import { canReadMeetingRaw } from '@useroothq/core';

const SAME_CALL_MS = 3 * 3600_000;
const NOTE_LOCK_MS = 5 * 60_000;
const TRANSCRIPT_MARK = /(?:^|\n)—+ *Transcript *—+\s*\n/;

const refOf = (r) => String(r.meta?.source_ref ?? '');
const at = (r) => new Date(r.meta?.date ?? r.valid_from ?? 0).getTime();

/** 'source://fathom/123' → { system: 'fathom', id: '123' }. */
export function parseRef(ref) {
  const m = /^source:\/\/([^/]+)\/(.+)$/.exec(String(ref ?? ''));
  return m ? { system: m[1], id: m[2] } : { system: null, id: null };
}

/** Claim rows to calls, newest first. `ref` is the row's id; `refs` is every recording of the call. */
export function foldMeetings(rows) {
  const byRef = new Map();
  for (const r of rows ?? []) {
    const ref = refOf(r);
    if (!ref) continue;
    (byRef.get(ref) ?? byRef.set(ref, []).get(ref)).push(r);
  }
  const groups = [...byRef.entries()]
    .map(([ref, g]) => ({ ref, refs: [ref], rows: g, at: Math.max(...g.map(at)) }))
    .sort((a, b) => b.at - a.at);

  const calls = [];
  for (const g of groups) {
    const people = new Set(g.rows.map(r => r.entity_id));
    const system = parseRef(g.ref).system;
    // Only a DIFFERENT recorder is a second recording: one note-taker twice is two calls.
    const same = calls.find(c => Math.abs(c.at - g.at) <= SAME_CALL_MS
      && !c.refs.some(ref => parseRef(ref).system === system)
      && c.rows.some(r => people.has(r.entity_id)));
    if (same) { same.refs.push(g.ref); same.rows.push(...g.rows); }
    else calls.push(g);
  }
  return calls;
}

/**
 * Each note row with its call's conversation card on its meta (`meta.card`), so canReadMeetingRaw can
 * class a call whose notes carry no stamp, and sees Keep private / Share memory (GET-1435). `cards` is
 * loadConversationCards' map, by ref. Pure: returns new rows.
 */
export function withConversationCards(rows, cards) {
  if (!cards?.size) return rows ?? [];
  return (rows ?? []).map(r => {
    const card = cards.get(refOf(r));
    return card ? { ...r, meta: { ...(r.meta ?? {}), card } } : r;
  });
}

const readable = (call, viewer, open) => call.rows.filter(r =>
  canReadMeetingRaw(r.meta, viewer, { open, entityId: r.entity_id }) || viewer.sharedRefs?.has(refOf(r)));

/** The recordings of a call this viewer may share: those they read in their own right, never by a share. */
export function sharableRefs(call, viewer, open) {
  return [...new Set(call.rows.filter(r => canReadMeetingRaw(r.meta, viewer, { open })).map(refOf))];
}

/**
 * Everyone a call's notes name, in the room's order: a note may sit on the company, or on one person
 * with the rest in participant_entity_ids (Fellow), or be one claim per attendee (the others).
 */
export function roomOf(call) {
  const ids = new Set();
  for (const r of call.rows) {
    for (const id of r.meta?.participant_entity_ids ?? []) ids.add(id);
  }
  for (const r of call.rows) ids.add(r.entity_id);
  return [...ids].filter(Boolean);
}

/** Does this viewer get the row? `book` is requestBook's set, null when they read every account. */
export function meetingListed(call, viewer, { open, book, internalRefs, companyOf, internal = new Set() }) {
  // Admins see every account, but not a personal call (GET-1143, GET-1269): a call on a personal
  // record, or marked personal itself, is its owner's alone. Their book holds every account but those.
  if (viewer.isAdmin) {
    if (readable(call, viewer, open).length) return true;
    if (call.rows.length && call.rows.every(r => r.meta?.visibility === 'personal')) return false;
    const outside = roomOf(call).filter(id => !internal.has(id));
    // A personal person anywhere in the room makes it their owner's call.
    return !book || outside.every(id => book.has(id));
  }
  if (readable(call, viewer, open).length) return true;
  if (call.refs.some(ref => internalRefs.has(ref))) return false;
  if (!book) return true;
  // Our own people are in the room but aren't accounts: only the outside side reaches the book.
  return roomOf(call).some(id => !internal.has(id) && (book.has(id) || book.has(companyOf.get(id))));
}

/**
 * The call as this viewer gets it. Someone who holds it only by a share gets the shared recordings
 * alone: a recording folded in beside them lends nothing, not its title, its page or its summary.
 * `byShare` keeps them away from the CRM too. Null when they get no row.
 */
export function callFor(call, viewer, opts) {
  if (meetingListed(call, { ...viewer, sharedRefs: null }, opts)) return call;
  const refs = call.refs.filter(ref => viewer.sharedRefs?.has(ref));
  if (!refs.length) return null;
  return { ...call, ref: refs[0], refs, rows: call.rows.filter(r => refs.includes(refOf(r))), byShare: true };
}

/** Where the note-takers put the recap ends and the words start. No marker: it's a note. */
export function splitNotes(content) {
  const text = String(content ?? '').trim();
  if (!text) return { recap: null, transcript: null };
  const m = TRANSCRIPT_MARK.exec(text);
  if (!m) return { recap: text, transcript: null };
  return {
    recap: text.slice(0, m.index).trim() || null,
    transcript: text.slice(m.index + m[0].length).trim() || null,
  };
}

/** A meeting's length in minutes: seconds or minutes, the same reading credits use (readLedger). */
export function meetingMinutes(meta) {
  const raw = Number(meta?.duration ?? meta?.duration_minutes ?? NaN);
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return Math.round(raw > 600 ? raw / 60 : raw);
}

const titleOf = (meta) => String(meta?.title ?? 'Meeting').replace(/^Meeting notes\s*[—-]\s*/i, '').trim() || 'Meeting';

/** What meeting_held rows hold about length, by the tool's meeting id. Fellow's lives only there. */
export function heldMinutes(rows) {
  const out = new Map();
  for (const r of rows ?? []) {
    const minutes = meetingMinutes({ duration_minutes: r.minutes });
    if (minutes == null) continue;
    const id = r.note_id ?? r.meeting_id
      ?? String(r.external_id ?? '').replace(`${r.source}_`, '').replace(new RegExp(`_${r.entity_id}$`), '');
    if (id && !out.has(id)) out.set(id, minutes);
  }
  return out;
}

/**
 * Where a call was held: the bot's own link, else the calendar event nearest it for someone in the
 * room. `events` are { entity_id, at, location } rows. Most note-takers don't say, nor does an event
 * from before we kept this, so a row can be blank.
 */
export function locationOf(call, { places = new Map(), events = [] }) {
  const own = call.refs.map(ref => places.get(parseRef(ref).id)).find(Boolean);
  if (own) return own;
  const room = new Set(roomOf(call));
  const gap = (e) => Math.abs(new Date(e.at).getTime() - call.at);
  const [near] = events.filter(e => room.has(e.entity_id) && gap(e) <= SAME_CALL_MS).sort((a, b) => gap(a) - gap(b));
  return near?.location ?? null;
}

/** The call's account: the company a note sits on, else the company most of the outside room is at. */
export function accountOf(call, { companyOf, companies, internal = new Set() }) {
  const filedOn = call.rows.map(r => companies.get(r.entity_id)).find(Boolean);
  if (filedOn) return filedOn;
  const votes = new Map();
  for (const id of roomOf(call)) {
    const companyId = internal.has(id) ? null : companyOf.get(id);
    if (companyId) votes.set(companyId, (votes.get(companyId) ?? 0) + 1);
  }
  const [top] = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  return top ? companies.get(top[0]) ?? null : null;
}

/** The outside people on the call: those we hold, then invited addresses we don't. */
function contactsOf(call, { contactsById, internal, ours }) {
  const out = [];
  const seen = new Set();
  for (const id of roomOf(call)) {
    const c = contactsById.get(id);
    if (!c || internal.has(id)) continue;
    if (c.email) seen.add(c.email.toLowerCase());
    out.push({ id: c.id, name: c.name || c.email || 'Unknown' });
  }
  for (const raw of call.rows.flatMap(r => r.meta?.attendee_emails ?? [])) {
    const email = String(raw).toLowerCase();
    if (!email.includes('@') || seen.has(email) || ours(email)) continue;
    seen.add(email);
    out.push({ id: null, name: email });
  }
  return out;
}

/** 'mel.ortiz@…' → 'Mel Ortiz', for a host we hold no user for. */
const nameFromEmail = (email) => String(email).split('@')[0].split(/[._-]+/).filter(Boolean)
  .map(w => w[0].toUpperCase() + w.slice(1)).join(' ') || null;

function hostOf(call, meta, hosts, hostsByEmail) {
  const named = hosts.get(meta.owner_user_id);
  if (named) return named;
  const email = call.rows.map(r => r.meta?.host_email).find(Boolean);
  if (!email) return null;
  return hostsByEmail.get(String(email).toLowerCase()) ?? nameFromEmail(email);
}

/** The Sharing cell: who a sharer gave it to, or who gave it to this viewer. */
function sharingOf(call, { viewer, open, shares, names }) {
  const own = viewer ? sharableRefs(call, viewer, open) : [];
  const canShare = own.length > 0;
  const mine = call.refs.flatMap(ref => shares.get(ref) ?? []).find(s => s.user_id === viewer?.userId);
  return {
    can_share: canShare,
    shared_with: [...new Set(own.flatMap(ref => shares.get(ref) ?? []).map(s => s.user_id))].filter(id => names.has(id))
      .map(id => ({ id, name: names.get(id) })),
    shared_by: !canShare && mine ? names.get(mine.shared_by) ?? 'A teammate' : null,
  };
}

/** One table row. Never holds content: the list query doesn't select it. */
export function buildMeetingRow(call, {
  companyOf, companies, hosts, hostsByEmail = new Map(), scores, minutes, pages,
  contactsById = new Map(), internal = new Set(), ours = () => false,
  viewer = null, open = false, shares = new Map(), names = new Map(), places, events,
}) {
  const lead = call.rows.find(r => r.meta?.owner_user_id) ?? call.rows[0];
  const meta = lead.meta ?? {};
  const ids = call.refs.map(ref => parseRef(ref).id);
  const pick = (map) => ids.map(id => map.get(id)).find(v => v != null) ?? null;
  const company = accountOf(call, { companyOf, companies, internal });
  return {
    id: call.ref,
    title: titleOf(meta),
    date: new Date(call.at).toISOString(),
    host: hostOf(call, meta, hosts, hostsByEmail),
    contacts: contactsOf(call, { contactsById, internal, ours }),
    account: company ? { id: company.id, name: company.name, domain: company.domain ?? null } : null,
    minutes: pick(minutes) ?? call.rows.map(r => meetingMinutes(r.meta)).find(v => v != null) ?? null,
    location: locationOf(call, { places, events }),
    source: parseRef(lead.meta?.source_ref).system,
    sources: [...new Set(call.refs.map(ref => parseRef(ref).system))],
    score: pick(scores),
    page_id: pick(pages),
    ...sharingOf(call, { viewer, open, shares, names }),
  };
}

/**
 * A call's words for this viewer. `readContent(claimId)` runs only for a recording they may read: the
 * first with words wins, and a viewer with none gets transcript_locked rather than an empty call.
 */
export async function meetingDetail(call, viewer, { open, readContent }) {
  const allowed = readable(call, viewer, open);
  let recap = null;
  let transcript = null;
  for (const r of allowed) {
    const parts = splitNotes(await readContent(r.id));
    recap ??= parts.recap;
    transcript ??= parts.transcript;
    if (recap && transcript) break;
  }
  return { recap, transcript, transcript_locked: allowed.length === 0 };
}

/** A call's meeting keys as the follow-up builder writes them: 'source://fellow/9' → 'fellow:9'. */
export function meetingKeysOf(call) {
  return call.refs.map(ref => { const { system, id } = parseRef(ref); return system ? `${system}:${id}` : null; }).filter(Boolean);
}

/**
 * The follow-up card a call produced: the one holding its key, else a card on the same account for a
 * meeting within the same-call window. The window is for a call whose card was built from another row
 * of it (the CRM's copy of the meeting has its own key). `others` are the account's other calls: a card
 * holding one of their keys, or nearer one of them, is theirs. Better no card than the wrong call's.
 */
export function followUpOf(call, cards, accountId, others = []) {
  const keys = new Set(meetingKeysOf(call));
  const list = cards ?? [];
  const held = list.find(c => (c.meetings ?? []).some(m => keys.has(m.key)));
  if (held) return held;
  const theirs = new Set(others.flatMap(meetingKeysOf));
  const gap = (c, at) => Math.min(...(c.meetings ?? []).map(m => Math.abs(new Date(m.at ?? 0).getTime() - at)), Infinity);
  const near = list.filter(c => accountId && c.account?.id === accountId && gap(c, call.at) <= SAME_CALL_MS
    && !(c.meetings ?? []).some(m => theirs.has(m.key))
    && !others.some(o => gap(c, o.at) < gap(c, call.at)));
  return near.sort((a, b) => gap(a, call.at) - gap(b, call.at))[0] ?? null;
}

/** The call's row in meeting_crm_notes, under any of its recordings. */
export async function noteRowOf(supabase, workspaceId, call) {
  const { data, error } = await supabase.from('meeting_crm_notes').select('meeting_ref, state, hubspot_note_id, created_at')
    .eq('workspace_id', workspaceId).in('meeting_ref', call.refs).limit(1).maybeSingle();
  if (error) throw error;
  return data ?? null;
}

/**
 * One note a call: take a row for every recording before HubSpot is called. { done: at } when it's
 * there, { busy: true } while another press runs, { unknown: true } when an earlier write may have
 * landed, {} when the rows are ours. A press that died has unknown outcome too, so nothing here ever
 * writes again on its own: `force` is a person who looked at HubSpot and said to.
 */
export async function takeNoteRow(supabase, workspaceId, call, userId, { now = Date.now(), force = false } = {}) {
  const held = await noteRowOf(supabase, workspaceId, call);
  if (held?.state === 'added' || held?.hubspot_note_id) return { done: held.created_at };
  const died = held?.state === 'writing' && now - new Date(held.created_at).getTime() >= NOTE_LOCK_MS;
  if (held?.state === 'writing' && !died) return { busy: true };
  if (held && !force) {
    if (died) await markNoteUnknown(supabase, workspaceId, call);
    return { unknown: true };
  }
  if (held) await supabase.from('meeting_crm_notes').delete().eq('workspace_id', workspaceId).in('meeting_ref', call.refs).neq('state', 'added');
  const { error } = await supabase.from('meeting_crm_notes').insert(call.refs.map(ref => ({
    workspace_id: workspaceId, meeting_ref: ref, created_by: userId,
  })));
  if (error?.code === '23505') return { busy: true };
  if (error) throw error;
  return {};
}

export async function markNoteUnknown(supabase, workspaceId, call) {
  await supabase.from('meeting_crm_notes').update({ state: 'unknown' }).eq('workspace_id', workspaceId)
    .in('meeting_ref', call.refs).eq('state', 'writing');
}

/** Search over what the row shows, then the page. */
export function pageOf(rows, { q = '', page = 1, pageSize = 50 } = {}) {
  const needle = String(q).trim().toLowerCase();
  const hits = !needle ? rows : rows.filter(r =>
    [r.title, r.account?.name, r.host, ...(r.contacts ?? []).map(c => c.name)].some(v => String(v ?? '').toLowerCase().includes(needle)));
  const start = (Math.max(1, page) - 1) * pageSize;
  return { rows: hits.slice(start, start + pageSize), total: hits.length, page: Math.max(1, page), page_size: pageSize };
}
