// Who was invited to a recorded meeting, from the calendar (GET-1174). A note-taker often gives a
// call's people without names (Fireflies sends addresses only) or gives no addresses at all (an
// ad-hoc call, a phone call). The calendar invite at the same time has both: each guest's address
// and the name they go by. The meeting's resolver reads it, so the person on the call is found or
// created even when the notes alone could not say who they were.
import { normalizeCalendarEvent, eventGuests } from './calendarEvent.mjs';

/** How far an invite's start may sit from the recording's and still be the same meeting. */
export const SAME_MEETING_MS = 20 * 60 * 1000;

const words = (s) => new Set(String(s ?? '').toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length >= 4 && !STOP.has(w)));
const STOP = new Set(['meeting', 'notes', 'call', 'sync', 'with', 'between', 'and', 'the', 'networking', 'catch', 'chat', 'zoom', 'google', 'meet']);
const flat = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');

/**
 * The invite that is this meeting, and its guests. `events` are raw calendar items. An invite counts
 * only when it is plainly the same meeting: it starts within SAME_MEETING_MS, and it shares a guest
 * address with the notes, or a word of the title, or a guest's name is a speaker on the recording.
 * Two invites that fit equally: none (never a guess). Returns [{ email, name }] or []. Pure.
 */
export function guestsOfSameMeeting(events, { startIso, title = '', attendeeEmails = [], speakerNames = [], ownEmails = new Set() }) {
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return [];
  const emails = new Set(attendeeEmails.map((e) => String(e ?? '').toLowerCase()).filter(Boolean));
  const titleWords = words(title.replace(/^meeting notes\s*[—-]\s*/i, ''));
  const spoken = new Set(speakerNames.map(flat).filter((n) => n.length >= 4));
  const fits = [];
  for (const raw of events ?? []) {
    const e = normalizeCalendarEvent(raw);
    if (!e || e.allDay) continue;
    const gap = Math.abs(Date.parse(e.start) - start);
    if (!(gap <= SAME_MEETING_MS)) continue;
    const guests = eventGuests(e, { ownAddresses: ownEmails }).map((g) => ({ email: g.email, name: g.name || null }));
    if (!guests.length) continue;
    const shared = guests.some((g) => emails.has(g.email) && !ownEmails.has(g.email));
    const sameTitle = [...words(e.summary)].some((w) => titleWords.has(w));
    const spokeHere = guests.some((g) => g.name && spoken.has(flat(g.name)));
    if (shared || sameTitle || spokeHere) fits.push({ gap, guests, strength: (shared ? 4 : 0) + (spokeHere ? 2 : 0) + (sameTitle ? 1 : 0) });
  }
  if (!fits.length) return [];
  fits.sort((a, b) => b.strength - a.strength || a.gap - b.gap);
  if (fits[1] && fits[1].strength === fits[0].strength && fits[1].gap === fits[0].gap) return [];
  return fits[0].guests;
}

/**
 * The guests of the workspace's calendar invite for a recorded meeting, read live from each connected
 * Google calendar around its start. Never throws: no calendar, a failed read, or no clear invite is [].
 */
export async function calendarGuestsAt(supabase, workspaceId, { startIso, title, attendeeEmails = [], speakerNames = [], ownEmails = new Set() }) {
  const start = Date.parse(startIso);
  if (!Number.isFinite(start)) return [];
  try {
    const { listEvents } = await import('../services/calendarSync.mjs');
    const { googleClientFor, hasGoogleTransport, nativeConnections } = await import('./googleClient.mjs');
    const { data: composioConns } = await supabase.from('workflow_provider_connections')
      .select('id, workspace_id, owner_user_id, account_email, managed_by, composio_connection_id, workflow_providers!inner(name)')
      .eq('workspace_id', workspaceId).eq('is_verified', true).eq('workflow_providers.name', 'google_calendar')
      .not('composio_connection_id', 'is', null);
    const conns = [...(composioConns ?? []), ...await nativeConnections(supabase, 'google_calendar', { workspaceId })]
      .filter((c, i, all) => hasGoogleTransport(c) && all.findIndex((x) => x.id === c.id) === i).slice(0, 4);
    const events = [];
    const own = new Set([...ownEmails, ...conns.map((c) => String(c.account_email ?? '').toLowerCase()).filter(Boolean)]);
    for (const conn of conns) {
      const client = await googleClientFor(supabase, conn).catch(() => null);
      if (!client) continue;
      const items = await listEvents(client, conn, {
        timeMin: new Date(start - SAME_MEETING_MS - 60 * 60 * 1000).toISOString(),
        timeMax: new Date(start + SAME_MEETING_MS).toISOString(),
      }).catch(() => []);
      events.push(...items);
    }
    return guestsOfSameMeeting(events, { startIso, title, attendeeEmails, speakerNames, ownEmails: own });
  } catch (err) {
    console.warn('[MEETING_RESOLVE] calendar read failed:', err?.message ?? err);
    return [];
  }
}
