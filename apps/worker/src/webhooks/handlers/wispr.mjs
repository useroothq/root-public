// Wispr Flow meetings (GET-1136). Not a webhook: Wispr has none, so pollers/wispr.mjs names the
// meetings and this reads each one over its MCP. It lives with the other notetakers' handlers
// because it is the same job: fetch, shape, then the shared recordedMeeting pipeline.
//
// Who was there is the difference. Wispr knows an address only when the meeting is linked to a
// calendar event; otherwise it has speaker names. An address is an attendee and can create a
// contact. A name alone links to someone we know, through the speaker-name match. A full name a
// person set, on a speaker or as `Name X Name` in the title, creates them with no address yet
// (GET-1087): plenty of people are only ever met on calls. A name heard in a transcript never does.

import { ingestRecordedMeeting } from '../recordedMeeting.mjs';
import { wisprClient, readTranscript } from '../../lib/wisprClient.mjs';
import { logSysEvent } from '../../utils/systemLog.mjs';

const GENERIC_SPEAKER = /^speaker\s*\d*$/i;
const LABEL = /^([^:\n]{2,60}):\s/;
const NOT_A_PERSON = /\b(inc|llc|ltd|gmbh|corp|co|team|sync|call|meeting|demo|intro|catch|group|labs?|ai)\b/i;

const fullName = (name) => {
  const words = String(name ?? '').trim().split(/\s+/);
  return words.length >= 2 && words.every(w => /^\p{Lu}/u.test(w)) && !NOT_A_PERSON.test(name) && !GENERIC_SPEAKER.test(name);
};

/** The full names in a `Name X Name` title. Pure. */
export function titleNames(title) {
  const parts = String(title ?? '').split(/\s+x\s+/i).map(p => p.trim());
  return parts.length < 2 ? [] : parts.filter(fullName);
}

export async function getWisprConnections(supabase, workspaceId = null) {
  const { data: provider } = await supabase
    .from('workflow_providers').select('id').eq('name', 'wispr').maybeSingle();
  if (!provider?.id) return [];
  let q = supabase.from('workflow_provider_connections')
    .select('id, workspace_id, owner_user_id, encrypted_credentials, created_at')
    .eq('is_verified', true).eq('provider_id', provider.id);
  if (workspaceId) q = q.eq('workspace_id', workspaceId);
  const { data } = await q;
  return data || [];
}

/** A Wispr meeting, its participants (null when unread) and transcript, as the pipeline wants them. */
export function shapeMeeting(meeting, people, transcriptText) {
  const participants = people?.participants ?? [];
  const self = participants.find(p => p.is_self);
  const ownerName = people?.user?.name || self?.name || null;
  const ownerEmail = people?.user?.email || self?.emails?.[0] || null;
  const others = participants.filter(p => !p.is_self);

  const named = new Set(others.filter(p => p.spoke && !p.emails?.length).map(p => p.name).filter(Boolean));
  const withAddress = new Set(others.filter(p => p.emails?.length).map(p => p.name?.toLowerCase()));
  for (const line of String(transcriptText ?? '').split('\n')) {
    const label = line.match(LABEL)?.[1]?.trim();
    if (!label || GENERIC_SPEAKER.test(label) || label === ownerName) continue;
    if (!withAddress.has(label.toLowerCase())) named.add(label);
  }
  // Who a person put there themselves. Anyone with an address is an attendee already.
  const namedPeople = [...new Set([
    ...titleNames(meeting.title), ...others.filter(p => p.origin === 'user' && !p.emails?.length).map(p => p.name),
  ])].filter(n => fullName(n) && n.toLowerCase() !== ownerName?.toLowerCase() && !withAddress.has(n.toLowerCase()));
  for (const n of namedPeople) named.add(n);

  const start = new Date(meeting.start ?? meeting.modified_at ?? Date.now());
  const end = meeting.end ? new Date(meeting.end) : null;
  return {
    title: meeting.title || 'Untitled Meeting',
    summary: meeting.summary || null,
    webUrl: meeting.share_link || null,
    occurredAt: (isNaN(start) ? new Date() : start).toISOString(),
    endedAt: end && !isNaN(end) ? end.toISOString() : null,
    transcriptText: transcriptText ? transcriptText.slice(0, 100_000) : null,
    speakerNames: [...named],
    namedPeople,
    repTalkShare: null,   // no timings in the transcript to measure it from
    attendees: others.filter(p => p.emails?.length).map(p => ({ name: p.name || null, email: p.emails[0].toLowerCase() })),
    ownerEmail, ownerName,
    organizerEmail: others.find(p => p.role === 'organizer')?.emails?.[0]?.toLowerCase() || null,
  };
}

async function readMeeting(client, id) {
  const meeting = await client.call('get_meeting', { meeting_id: id, view_content: { char_limit: 1 } });
  const people = await client.call('get_meeting_participants_enriched', { meeting_id: id }).catch(() => null);
  const transcript = meeting.has_transcript ? await readTranscript(client, id) : '';
  return { meeting, people, transcript };
}

export async function reprocessWispr(supabase, workspaceId, body, { onceOnly = false, fetchImpl } = {}) {
  const meetingId = body?.data?.id || body?.id || null;
  if (!meetingId) throw new Error('meeting_id_required');
  const resolveToEntityId = body?.resolveToEntityId || null;

  const connections = await getWisprConnections(supabase, workspaceId);
  const ordered = body?.connectionId
    ? [...connections].sort((a, b) => (b.id === body.connectionId) - (a.id === body.connectionId))
    : connections;

  let found = null;
  let recorderUserId = null;
  let lastErr = null;
  for (const conn of ordered) {
    try {
      found = await readMeeting(wisprClient(supabase, conn, fetchImpl ? { fetchImpl } : undefined), meetingId);
      recorderUserId = conn.owner_user_id || null;
      break;
    } catch (err) {
      // A tool error is this person not having the meeting: try the next. Anything else is an outage.
      if (err?.code !== 'wispr_tool_error') lastErr = err;
    }
  }
  if (!found) {
    if (lastErr) throw lastErr;
    await logSysEvent(supabase, {
      workspaceId, source: 'wispr', eventType: 'webhook_received',
      summary: `Wispr Flow meeting ${meetingId} could not be read by any connection here`,
      metadata: { note_id: meetingId, logged: 0, reason: 'note_not_found' },
    });
    return { logged: 0, reason: 'note_not_found' };
  }

  return ingestRecordedMeeting(supabase, workspaceId, {
    source: 'wispr', label: 'Wispr Flow', meetingId,
    ...shapeMeeting(found.meeting, found.people, found.transcript),
    recorderUserId, resolveToEntityId,
  }, { onceOnly });
}

/** The text of a meeting by id, for a filed meeting read later. */
export async function fetchWisprText(supabase, workspaceId, id) {
  for (const conn of await getWisprConnections(supabase, workspaceId)) {
    try {
      const client = wisprClient(supabase, conn);
      const m = await client.call('get_meeting', { meeting_id: id, view_content: { char_limit: 1 } });
      const text = m.has_transcript ? await readTranscript(client, id) : '';
      return text || m.summary || null;
    } catch { /* not this person's */ }
  }
  return null;
}
