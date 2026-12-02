// What a sync filed from a notetaker, and which of it is still unread (GET-1087).
//
// A sync files one row per attendee and the meeting's document, and reads nothing. A read works from
// those rows, so it needs the meeting they belong to. The api prices the same list the worker reads,
// so the rules live here: the two cannot drift, and neither imports the other.

import { recordObservation } from '../db/observations.js';

/** The sources a meeting read covers: the ones whose transcript a sync files. A calendar row has nothing to read. */
export const READABLE_MEETING_SOURCES = ['fireflies', 'fathom', 'granola', 'wispr'];

const PREFIX = { fireflies: 'ff_', fathom: 'fathom_', granola: 'granola_', wispr: 'wispr_' };
const CONTACT_TAIL = /_[0-9a-f]{8}-[0-9a-f-]{27}$/i;

/** The provider's meeting id from a filed row (`<prefix><meeting>_<contact>`), or null. Pure. */
export function filedMeetingId(row) {
  const prefix = PREFIX[row?.source];
  const key = String(row?.external_id ?? '');
  if (!prefix || !key.startsWith(prefix)) return null;
  return key.slice(prefix.length).replace(CONTACT_TAIL, '') || null;
}

/** `source://<system>/<id>`: the same pointer the document and every citation carry. Pure. */
export function filedMeetingRef(row) {
  const id = filedMeetingId(row);
  return id ? `source://${row.source}/${id}` : null;
}

/**
 * Which refs were really read. A finished read (its `done` stamp, GET-1174) is a read, whatever it
 * found. A claim citing the meeting is a read, unless it is the document a sync filed. A ledger
 * stamp is a read too, unless all that backs it is such a document: until GET-1087 the sweep stamped
 * those, so a synced meeting looked read and could never be. (A live read cut short leaves only its
 * transcript, which still counts here so a backfill never pays twice for an old call; the retry
 * sweep finds those itself, in a short window: workers/retryUnreadMeetings.) Pure.
 */
export function readRefsFrom({ stamps = [], claims = [], done = [] }) {
  const read = new Set(done), filed = new Set();
  for (const c of claims) (c.filed ? filed : read).add(c.ref);
  for (const ref of stamps) if (!filed.has(ref)) read.add(ref);
  return read;
}

/** The stamp a finished meeting read leaves (GET-1174): read, whether it found anything or not. */
export const READ_DONE = 'meeting.read_done';
export const readDoneId = (ref) => `read_done_${ref}`;

export async function stampMeetingRead(supabase, workspaceId, { ref, entityId, source }) {
  if (!ref || !entityId) return null;
  return recordObservation(supabase, {
    workspaceId, entityId, kind: 'state', property: READ_DONE, value: { ref, read_at: new Date().toISOString() },
    source: source || 'system', method: 'extraction', externalId: readDoneId(ref),
  }).catch(() => null);
}

/** The filed rows grouped into meetings, leaving out the ones in `readRefs`. Pure. */
export function unreadFiledMeetings(rows, readRefs = new Set()) {
  const meetings = new Map();
  for (const row of rows ?? []) {
    const ref = filedMeetingRef(row);
    if (!ref || readRefs.has(ref)) continue;
    if (!meetings.has(ref)) meetings.set(ref, []);
    meetings.get(ref).push(row);
  }
  return meetings;
}

const PAGE = 1000;
async function paged(query, max = 50_000) {
  const rows = [];
  for (let from = 0; from < max; from += PAGE) {
    const { data, error } = await query().range(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...(data ?? []));
    if ((data ?? []).length < PAGE) break;
  }
  return rows;
}

/** Every filed notetaker row in the window. */
export function loadFiledMeetingRows(supabase, workspaceId, since, select = 'id, source, external_id, observed_at, owner_user_id') {
  return paged(() => supabase.from('observations').select(select)
    .eq('workspace_id', workspaceId).eq('property', 'interaction.meeting_held')
    .in('source', READABLE_MEETING_SOURCES).gte('observed_at', since).order('id', { ascending: true }));
}

/** The meetings already read in this workspace. Database reads only. */
export async function loadReadMeetingRefs(supabase, workspaceId) {
  const stamped = await paged(() => supabase.from('observations').select('id, external_id')
    .eq('workspace_id', workspaceId).eq('property', 'noema.read').in('source', READABLE_MEETING_SOURCES)
    .order('id', { ascending: true }));
  const claims = [];
  for (const source of READABLE_MEETING_SOURCES) {
    // A range on property, never a prefix LIKE: the LIKE cannot use the index (GET-396/414).
    claims.push(...await paged(() => supabase.from('claims')
      .select('id, ref:value->metadata->>source_ref, filed:value->metadata->>filed_unread, doc:value->metadata->>doc_type')
      .eq('workspace_id', workspaceId).gte('property', 'note.').lt('property', 'note/')
      .like('value->metadata->>source_ref', `source://${source}/%`).order('id', { ascending: true })));
  }
  const done = await paged(() => supabase.from('observations').select('id, external_id')
    .eq('workspace_id', workspaceId).eq('property', READ_DONE).order('id', { ascending: true }));
  return readRefsFrom({ stamps: stamped.map(s => String(s.external_id).replace(/^read_/, '')), claims,
    done: done.map(d => String(d.external_id).replace(/^read_done_/, '')) });
}

/**
 * Live reads cut short (GET-1174): a call whose transcript live ingest filed, which then has no fact
 * and no finished-read stamp after `settleMs`. The read runs in the background after the document is
 * saved, so a worker restart in those minutes lost it, and nothing read the call again. A document a
 * sync filed is left alone (it waits for a read someone asks for), and so is anything filed before
 * `since`: old calls are a backfill's to read, which counts a transcript as read so as never to pay
 * twice. `docs` [{ ref, filedAt, filedUnread }], `facts` and `done` sets of refs. Pure.
 */
export const CUT_SHORT_SINCE = '2026-11-06T17:00:00Z';
export function cutShortMeetings({ docs = [], facts = new Set(), done = new Set(), now = Date.now(), settleMs = 20 * 60_000, since = CUT_SHORT_SINCE }) {
  const out = new Set();
  const sinceMs = Date.parse(since);
  for (const d of docs) {
    const at = Date.parse(d.filedAt);
    if (!d.ref || d.filedUnread || !Number.isFinite(at) || at < sinceMs || now - at < settleMs) continue;
    if (facts.has(d.ref) || done.has(d.ref)) continue;
    out.add(d.ref);
  }
  return out;
}

/**
 * A call whose read failed stays unread (GET-1267). The live ingest saves the call's notes as an
 * ordinary document, and the read ledger stamps a call read the first time any claim cites it; so a
 * read that failed on credits or a provider outage left the call looking read, and no backfill or
 * re-read would touch it again. This marks its notes `filed_unread` (what a sync files, which waits
 * for a read) and removes a read stamp that nothing but those notes backs. A call with facts was
 * read and keeps its stamp. Returns { flagged, unstamped }.
 */
export async function markMeetingUnread(supabase, workspaceId, ref) {
  if (!ref) return { flagged: 0, unstamped: false };
  const { data: rows, error } = await supabase.from('claims').select('id, value')
    .eq('workspace_id', workspaceId).gte('property', 'note.').lt('property', 'note/').is('invalid_at', null)
    .eq('value->metadata->>source_ref', ref).limit(500);
  if (error) throw error;
  const isDoc = (c) => !!c?.value?.metadata?.doc_type;
  let flagged = 0;
  for (const c of (rows ?? []).filter(isDoc)) {
    if (c.value.metadata.filed_unread) continue;
    const value = { ...c.value, metadata: { ...c.value.metadata, filed_unread: true } };
    const { error: e } = await supabase.from('claims').update({ value }).eq('workspace_id', workspaceId).eq('id', c.id);
    if (e) throw e;
    flagged++;
  }
  const read = (rows ?? []).some((c) => !isDoc(c));
  if (read) return { flagged, unstamped: false };
  const { error: d } = await supabase.from('observations').delete()
    .eq('workspace_id', workspaceId).eq('property', 'noema.read').eq('external_id', `read_${ref}`);
  if (d) throw d;
  return { flagged, unstamped: true };
}
