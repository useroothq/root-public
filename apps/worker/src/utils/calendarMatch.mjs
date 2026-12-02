// Who was on a recorded call that came with nobody on it (GET-1166). A note-taker that was not tied
// to a calendar event (Wispr Flow started by hand, a Granola note with no invite) arrives with no
// attendees and an unnamed "Speaker 2", and used to be parked as unmatched. The calendar usually
// knows: the invite for that slot has the guest list. So we look for the recorder's event that
// overlaps the recording and use its guests as the attendees.
//
// What counts as the same meeting: the event started within MATCH_WINDOW_MS of the recording, or the
// two windows overlap. An all-day event, a cancelled one, or one with no one else on it never does.
// If one event fits, it is used. If several do, the one whose title or guests fit the recording is
// used; when that still leaves more than one (or none), nothing is guessed.
//
// Where the events come from: what the calendar scan already stored (one observation per guest,
// with the event id and every guest's address), then, when that has nothing for the slot, the
// recorder's Google Calendar read live through the same connection code the scan uses.

import { normalizeCalendarEvent, isNonHumanEmail } from './calendarEvent.mjs';

export const MATCH_WINDOW_MS = 20 * 60_000;
const LOOK_AROUND_MS = 3 * 3600_000;

const words = (s) => new Set(String(s ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter(w => w.length > 2 && !['meeting', 'call', 'sync', 'with', 'and', 'the'].includes(w)));
const overlapWords = (a, b) => { for (const w of a) if (b.has(w)) return true; return false; };

/** Whether an event is in the recording's slot (pure). */
export function inSlot(event, { start, end = null }) {
  const s = Date.parse(event.start);
  const rs = Date.parse(start);
  if (Number.isNaN(s) || Number.isNaN(rs)) return false;
  if (Math.abs(s - rs) <= MATCH_WINDOW_MS) return true;
  const e = event.end ? Date.parse(event.end) : null;
  const re = end ? Date.parse(end) : null;
  if (e == null || re == null || Number.isNaN(e) || Number.isNaN(re)) return false;
  return s < re && rs < e;
}

/**
 * The guests of an event, as a note-taker's attendees (pure): everyone but the recorder under any of
 * their addresses, and machines. `own`: Set of the recorder's addresses.
 */
export function guestsAsAttendees(event, own = new Set()) {
  return (event.attendees ?? [])
    .filter(a => a.email && !a.self && !own.has(a.email) && !isNonHumanEmail(a.email))
    .map(a => ({ name: a.name || null, email: a.email }));
}

/**
 * The one event that is this recording (pure), or null. `events`: normalized calendar events.
 * `recording`: { start, end?, title?, names? }, names being any names the recording carries
 * (speakers, people in the title). `own`: the recorder's addresses.
 */
export function pickCalendarEvent(events, recording, own = new Set()) {
  const seen = new Set();
  const fits = (events ?? []).filter(e => {
    if (!e || e.allDay || e.status === 'cancelled' || seen.has(e.id)) return false;
    seen.add(e.id);
    if (e.attendees?.some(a => a.self && a.responseStatus === 'declined')) return false;
    return guestsAsAttendees(e, own).length > 0 && inSlot(e, recording);
  });
  if (fits.length <= 1) return fits[0] ?? null;
  const title = words(recording.title);
  const names = words((recording.names ?? []).join(' '));
  const close = fits.filter(e => {
    if (overlapWords(title, words(e.summary))) return true;
    const guests = guestsAsAttendees(e, own);
    const guestWords = words(guests.map(g => `${g.name ?? ''} ${g.email.split('@')[0].replace(/[._-]+/g, ' ')}`).join(' '));
    return overlapWords(names, guestWords) || overlapWords(title, guestWords);
  });
  return close.length === 1 ? close[0] : null;
}

/** Calendar events the scan stored around a time, rebuilt from its per-guest observations. */
async function storedEvents(supabase, workspaceId, startIso) {
  const t = Date.parse(startIso);
  const { data } = await supabase.from('observations')
    .select('raw, observed_at')
    .eq('workspace_id', workspaceId).eq('source', 'google_calendar')
    .in('property', ['interaction.meeting_scheduled', 'interaction.meeting_held'])
    .gte('observed_at', new Date(t - LOOK_AROUND_MS).toISOString())
    .lte('observed_at', new Date(t + LOOK_AROUND_MS).toISOString())
    .limit(200);
  const by = new Map();
  for (const r of data ?? []) {
    const raw = r.raw ?? {};
    if (!raw.event_id || by.has(raw.event_id)) continue;
    const e = normalizeCalendarEvent({
      id: raw.event_id, summary: raw.summary, start: { dateTime: raw.start_time || r.observed_at },
      organizer: raw.organizer_email ? { email: raw.organizer_email } : undefined,
      attendees: (raw.attendee_emails ?? []).map(email => ({ email })),
    });
    if (e) by.set(raw.event_id, e);
  }
  return [...by.values()];
}

/** The recorder's Google Calendar events around a time, read live (the scan's own list call). */
async function liveEvents(supabase, workspaceId, ownerUserId, startIso) {
  const [{ googleClientFor, hasGoogleTransport, nativeConnections }, { listEvents }] = await Promise.all([
    import('./googleClient.mjs'), import('../services/calendarSync.mjs'),
  ]);
  const { data } = await supabase.from('workflow_provider_connections')
    .select('id, workspace_id, owner_user_id, account_email, managed_by, composio_connection_id, workflow_providers!inner(name)')
    .eq('workspace_id', workspaceId).eq('is_verified', true).eq('workflow_providers.name', 'google_calendar');
  const conns = [...(data ?? []), ...await nativeConnections(supabase, 'google_calendar', { workspaceId })]
    .filter(c => hasGoogleTransport(c) && (!ownerUserId || !c.owner_user_id || c.owner_user_id === ownerUserId));
  const t = Date.parse(startIso);
  const out = [];
  for (const conn of conns) {
    try {
      const client = await googleClientFor(supabase, conn);
      if (!client) continue;
      const items = await listEvents(client, conn, { timeMin: new Date(t - LOOK_AROUND_MS).toISOString(), timeMax: new Date(t + LOOK_AROUND_MS).toISOString() });
      out.push(...items.map(normalizeCalendarEvent).filter(Boolean));
    } catch (e) {
      console.warn(`[CALENDAR_MATCH] calendar ${conn.id} unreadable:`, e.message);
    }
  }
  return out;
}

/**
 * The attendees of a recording that came with none, from the calendar (GET-1166), or null.
 * `recording`: { start, end?, title?, names?, ownerUserId?, ownEmails? }. Returns
 * { attendees, organizerEmail, eventId, title, from: 'stored' | 'live' }.
 */
export async function calendarAttendeesFor(supabase, workspaceId, recording, deps = {}) {
  if (!recording?.start || Number.isNaN(Date.parse(recording.start))) return null;
  const own = new Set((recording.ownEmails ?? []).filter(Boolean).map(e => String(e).toLowerCase()));
  if (recording.ownerUserId) {
    const { loadMemberIdentities } = await import('@useroothq/core');
    const members = await (deps.loadMembers ?? loadMemberIdentities)(supabase, workspaceId).catch(() => []);
    for (const e of members.find(m => m.userId === recording.ownerUserId)?.emails ?? []) own.add(e);
  }
  const sources = [
    ['stored', () => (deps.storedEvents ?? storedEvents)(supabase, workspaceId, recording.start)],
    ['live', () => (deps.liveEvents ?? liveEvents)(supabase, workspaceId, recording.ownerUserId ?? null, recording.start)],
  ];
  for (const [from, read] of sources) {
    const events = await read().catch((e) => { console.warn(`[CALENDAR_MATCH] ${from} events unreadable:`, e.message); return []; });
    const hit = pickCalendarEvent(events, recording, own);
    if (hit) {
      return {
        attendees: guestsAsAttendees(hit, own), from, eventId: hit.id, title: hit.summary,
        organizerEmail: hit.organizerEmail && !own.has(hit.organizerEmail) ? hit.organizerEmail : null,
      };
    }
  }
  return null;
}
