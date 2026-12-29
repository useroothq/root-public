// One recorded meeting into the graph: the same steps whichever notetaker recorded it.
//
// The notetaker's handler fetches the meeting and shapes it; this resolves the room, logs the
// timeline, keeps the notes, extracts once for the whole room, scores the call and queues what it
// could not place. `source` is the tool's name, and it keys everything: the activity external ids,
// the `source://` pointers and the evidence dedup.

import { saveDocument, resolveCallHost, attributeRelationship, isEntityInternal, markMeetingUnread } from '@useroothq/core';
import { readFinished } from '../utils/readFinished.mjs';
import { logActivity, filedUnreadMeeting } from '../utils/activity.mjs';
import { extractMeetingSignals } from '../signals/index.mjs';
import { engineV2Live, readWithEngineV2, v2CannotRead } from '../signals/engineV2Live.mjs';
import { routeCall } from '../signals/relationship.mjs';
import { summarizeInternalMeeting } from '../signals/meetingSummary.mjs';
import { scoreCall, recordSecondRecording } from '../signals/callScore.mjs';
import { resolveMeetingContacts, sameMeetingAlreadyLogged } from '../utils/resolveMeeting.mjs';
import { writeEvidenceFile, normalizeMeeting } from '../lib/evidence/index.mjs';
import { recordUnresolved, markUnresolvedResolved } from '../utils/unresolvedIngest.mjs';
import { logSysEvent } from '../utils/systemLog.mjs';
import { calendarAttendeesFor } from '../utils/calendarMatch.mjs';
import { matchWorkspaceExclusion } from '../lib/workspaceExclusions.mjs';

export async function ingestRecordedMeeting(supabase, workspaceId, {
  source, label, meetingId: noteId, title, summary, webUrl, occurredAt,
  transcriptText, speakerNames, namedPeople = [], repTalkShare, attendees,
  ownerEmail, organizerEmail, ownerName = null, recorderUserId = null, resolveToEntityId = null, endedAt = null,
}, { onceOnly = false, calendarAttendees = calendarAttendeesFor } = {}) {
  // Nobody on it but the recorder (GET-1166): the calendar invite for that slot says who was there.
  const recorderLc = String(ownerEmail ?? '').toLowerCase();
  if (!resolveToEntityId && !attendees.some(a => a.email && a.email.toLowerCase() !== recorderLc)) {
    const found = await calendarAttendees(supabase, workspaceId, {
      start: occurredAt, end: endedAt, title, names: [...(speakerNames ?? []), ...namedPeople],
      ownerUserId: recorderUserId, ownEmails: [ownerEmail],
    }).catch((e) => { console.warn(`[${source}] calendar lookup failed:`, e.message); return null; });
    if (found?.attendees?.length) {
      console.log(`[${source}] workspace=${workspaceId} note ${noteId}: no attendees; ${found.attendees.length} from the calendar event "${found.title}" (${found.from})`);
      attendees = [...attendees, ...found.attendees];
      organizerEmail = organizerEmail || found.organizerEmail;
    }
  }

  // Respect workspace-scoped exclusions (e.g. secondary companies / archived co-founders).
  const exclusionReason = matchWorkspaceExclusion(workspaceId, {
    title,
    emails: [...(attendees ?? []).map((a) => a?.email), organizerEmail].filter(Boolean),
    names: [...(attendees ?? []).map((a) => a?.name), ...(speakerNames ?? []), ...(namedPeople ?? [])].filter(Boolean),
  });
  if (exclusionReason) {
    console.log(`[${source}] workspace=${workspaceId} note ${noteId}: skipped (${exclusionReason})`);
    return { logged: 0, skipped: true, reason: exclusionReason };
  }

  // What the fact extractor reads — the verbatim transcript is the richest intent
  // signal; the AI summary is the display fallback. Mirrors Fireflies exactly.
  const extractionText = (transcriptText && transcriptText.length >= 40)
    ? transcriptText.slice(0, 200_000)
    : summary;
  const meetingSummary = summary
    || (transcriptText ? transcriptText.slice(0, 12_000) : `Meeting: ${title}`);
  const notesContent = [
    summary,
    transcriptText ? `———— Transcript ————\n\n${transcriptText}` : null,
  ].filter(Boolean).join('\n\n') || null;

  // Resolve who this meeting belongs to: attendee identity match + co-attendance +
  // transcript speaker-name match. Owner (the rep) is the host to exclude.
  const contacts = await resolveMeetingContacts(supabase, workspaceId, {
    startTime:      occurredAt,
    title,
    attendees,
    organizerEmail: ownerEmail,
    source,
    speakerNames,
    namedPeople,
    createMissing:  true,
  });

  if (resolveToEntityId && !contacts.some(c => c.id === resolveToEntityId)) {
    const { data: forced } = await supabase.from('contacts')
      .select('id, company_id, company, email, first_name, last_name, channels')
      .eq('workspace_id', workspaceId).eq('id', resolveToEntityId).maybeSingle();
    if (forced) contacts.push(forced);
    else console.warn(`[${source}] resolveToEntityId ${resolveToEntityId} not found in ws ${workspaceId}`);
  }

  // Who owns the call (GET-246): the calendar organizer when they are on the team, whoever
  // recorded it; otherwise the teammate whose Granola recorded it. Relationships, the evidence
  // file and the scorecard all attribute to them.
  const meetingOwnerUserId = await resolveCallHost(supabase, workspaceId, {
    organizerEmail: organizerEmail || null,
    recorderEmail:  ownerEmail,
    recorderUserId,
  });
  const recorder = { name: ownerName, email: ownerEmail, userId: recorderUserId };

  // Same-meeting guard: if another note-taker (Fireflies/Fathom) already logged this
  // exact call, don't double-log or re-extract. Different external_id prefix, same room.
  const dupMeeting = await sameMeetingAlreadyLogged(supabase, workspaceId, {
    contactIds: contacts.map(c => c.id),
    occurredAt,
    externalIdPrefix: `${source}_${noteId}_`,
  }).catch(() => false);
  if (dupMeeting) {
    // Another teammate's note-taker already put this call on the timeline. Don't log or extract it
    // twice, but don't drop it either: keep its transcript and add it to the call (GET-246).
    console.log(`[${source}] workspace=${workspaceId} note ${noteId}: another recording of a call already ingested — adding it to that call`);
    await recordSecondRecording(supabase, workspaceId, {
      source, meetingId: noteId, title, url: webUrl, contacts, occurredAt, notesContent,
      transcript: extractionText, hostUserId: meetingOwnerUserId, recorder,
      namedSpeakers: speakerNames.length > 0, repTalkShare,
    });
    return { logged: 0, deduped: true };
  }

  let logged = 0;
  const externals = [];
  const internals = [];
  const callRef = `source://${source}/${noteId}`;
  // Check whether a relationship change or manual retry queued this call for a forced re-read.
  const isReread = !!(await supabase
    .from('call_relationships')
    .select('reread_requested_at')
    .eq('workspace_id', workspaceId)
    .eq('source_ref', callRef)
    .maybeSingle()
    .then((r) => r?.data?.reread_requested_at, () => null));

  // Treat workspace members as internal even if their legacy contact record wasn't flagged is_internal
  // yet — keeps recordedMeeting and engineV2's peopleFor() aligned so co-founder calls never fall into
  // the crack between the external and internal pipelines.
  const normFlat = (s) => String(s ?? '').toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]+/gu, '');
  const { data: wsMembers } = await supabase.from('workspace_members')
    .select('users(name, email)').eq('workspace_id', workspaceId).then((r) => r, () => ({ data: [] }));
  const memberEmails = new Set((wsMembers ?? []).map((m) => String(m?.users?.email ?? '').trim().toLowerCase()).filter(Boolean));
  const memberNames = new Set((wsMembers ?? []).flatMap((m) => [m?.users?.name, m?.users?.email?.split('@')[0]]).map(normFlat).filter(Boolean));
  const isMemberContact = (c) => {
    const email = String(c?.email ?? '').trim().toLowerCase();
    if (email && memberEmails.has(email)) return true;
    const full = normFlat([c?.first_name, c?.last_name].filter(Boolean).join(' '));
    return !!full && memberNames.has(full);
  };

  for (const contact of contacts) {
    const result = await logActivity(supabase, {
      workspaceId,
      contactId:   contact.id,
      companyId:   contact.company_id || null,
      type:        'meeting_held',
      source,
      externalId:  `${source}_${noteId}_${contact.id}`,
      occurredAt,
      description: `Meeting: ${title}`,
      summary:     meetingSummary,
      rawData:     { title, note_id: noteId, url: webUrl },
      ownerUserId: meetingOwnerUserId,
      // Timeline for every attendee; extraction runs ONCE for the room, below.
      suppressExtraction: true,
    });
    if (!result) {
      // Filed by a sync-only run and never read (GET-1087), OR queued for a forced re-read
      // after a person's relationship changed: include every participant so Engine V2 re-reads cleanly.
      const filed = isReread
        ? { id: null }
        : await filedUnreadMeeting(supabase, { workspaceId, source, externalId: `${source}_${noteId}_${contact.id}`, sourceRef: callRef, replay: onceOnly });
      if (filed) {
        const internal = isMemberContact(contact) || await isEntityInternal(supabase, workspaceId, contact.id).catch(() => false);
        if (internal) internals.push(contact.id);
        else externals.push({
          contactId: contact.id, activityId: filed.id,
          name: [contact.first_name, contact.last_name].filter(Boolean).join(' ') || contact.email,
          company: contact.company || null, companyId: contact.company_id || null,
        });
      }
      continue;
    }
    logged++;

    let internal = isMemberContact(contact);
    if (!internal) {
      try { internal = await isEntityInternal(supabase, workspaceId, contact.id); }
      catch { /* on failure treat as external — losing signal is worse */ }
    }

    if (!internal) {
      externals.push({
        contactId:  contact.id,
        activityId: result.id,
        name:       [contact.first_name, contact.last_name].filter(Boolean).join(' ') || contact.email,
        company:    contact.company || null,
        companyId:  contact.company_id || null,
      });
    } else {
      internals.push(contact.id);
    }

    if (meetingOwnerUserId && !internal) {
      try { await attributeRelationship(supabase, workspaceId, contact.id, meetingOwnerUserId, { at: occurredAt }); }
      catch (e) { console.warn(`[${source}] attribute failed`, e.message); }
    }

    // ONE meeting-notes document per call (summary on top, transcript below), plus an
    // evidence file in the hosting rep's vault. Gated on `result` so retries don't dup.
    if (notesContent) {
      await saveDocument(supabase, workspaceId, {
        entityId: contact.id,
        type:     'meeting_notes',
        title:    `Meeting notes — ${title}`,
        content:  notesContent,
        date:     occurredAt,
        source,
        // source_ref — the one join key across every note-taker. See fireflies.mjs.
        meta:     { source_ref: `source://${source}/${noteId}`, note_id: noteId, url: webUrl || null, owner_user_id: meetingOwnerUserId ?? null,
          // Everyone on the invite by address (GET-459): what decides whether it was internal.
          attendee_emails: attendees.map(a => a.email).filter(Boolean) },
      }).catch(() => {});
      if (!internal && meetingOwnerUserId) {
        const ev = normalizeMeeting({ title, recap: summary, transcript: transcriptText, url: webUrl });
        await writeEvidenceFile(supabase, {
          workspaceId, ownerUserId: meetingOwnerUserId, entityId: contact.id, companyId: contact.company_id || null,
          type: 'meeting', source, dedupKey: `${source}:${noteId}`, sourceRef: `source://${source}/${noteId}`,
          occurredAt, title: ev.title, markdown: ev.markdown,
        });
      }
    }
  }

  // One extraction pass over the whole room (external calls → CRM facts/intent;
  // internal-only calls → team insights).
  // Who the call is with, read once before extraction and scoring run beside each other (GET-1147):
  // the extraction reads this verdict, and scoreCall skips a call with no one we sell to.
  if (externals.length && extractionText) {
    await routeCall({ supabase, workspaceId, participants: externals, transcript: extractionText, title, occurredAt, sourceRef: `source://${source}/${noteId}`, ownerUserId: meetingOwnerUserId,
      ourNames: [...contacts.filter(c => internals.includes(c.id)).map(c => [c.first_name, c.last_name].filter(Boolean).join(' ')), recorder?.name].filter(Boolean) });
    // Engine v2 reads every call with a transcript (GET-1174): the four passes, filed onto the
    // records. A call with only a note-taker's summary goes to the old reader, which reads summaries.
    const ref = `source://${source}/${noteId}`;
    const since = new Date().toISOString();
    const finished = () => readFinished(supabase, workspaceId, { ref, entityId: externals[0]?.contactId, source, since });
    const legacy = () =>
      extractMeetingSignals({ onceOnly, supabase, title, workspaceId, participants: externals, summary: extractionText,
      source, occurredAt, sourceRef: `source://${source}/${noteId}`,
      ownerUserId: meetingOwnerUserId ?? undefined, internalIds: internals,   // memory (GET-1152)
      // Our side by name, so a fact quoting the rep is dropped rather than filed on the customer (GET-417).
      ourNames: [...contacts.filter(c => internals.includes(c.id)).map(c => [c.first_name, c.last_name].filter(Boolean).join(' ')), recorder?.name].filter(Boolean) })
        .then(finished);
    (engineV2Live()
      ? readWithEngineV2(supabase, workspaceId, { sourceRef: ref, title, occurredAt, source, text: extractionText,
          contactIds: [...externals.map(e => e.contactId), ...internals], force: isReread })
        .then(r => (v2CannotRead(r) ? legacy() : r?.unread ? null : finished()))
      : legacy())
      .catch(async err => {
        console.warn(`[${source}] meeting read failed`, err.message);
        // A read that failed leaves the call unread, never looking read (GET-1267).
        await markMeetingUnread(supabase, workspaceId, ref).catch(() => {});
      });
  } else if (internals.length && extractionText) {
    // Single-spine ingestion (GET-1991): Engine V2 owns internal/co-founder calls end-to-end
    // (workspace-anchored facts, clear decisions -> brain/DECISIONS.md, observations -> Internal
    // Insights, internal tasks -> MCP, second-hand mentions -> target records). Legacy
    // summarizeInternalMeeting only runs as a fallback when ENGINE_V2_LIVE=false or v2 cannot read.
    const ref = `source://${source}/${noteId}`;
    const since = new Date().toISOString();
    const legacyInternal = () => summarizeInternalMeeting({ supabase, workspaceId, transcript: extractionText, title: title, occurredAt,
      sourceRef: ref, sourceSystem: source, subjectEntityId: internals[0],
      participants: contacts.filter(c => internals.includes(c.id)).map(c => [c.first_name, c.last_name].filter(Boolean).join(' ')),
      ownerUserId: meetingOwnerUserId ?? null, participantIds: internals, dispatch: !onceOnly });
    const finished = () => readFinished(supabase, workspaceId, { ref, entityId: internals[0], source, since });
    (engineV2Live()
      ? readWithEngineV2(supabase, workspaceId, { sourceRef: ref, title, occurredAt, source, text: extractionText, contactIds: internals, force: isReread })
        .then(r => (v2CannotRead(r) ? legacyInternal().then(finished) : r?.unread ? null : finished()))
      : legacyInternal().then(finished))
      .catch(async err => {
        console.warn(`[${source}] internal meeting read failed`, err.message);
        await markMeetingUnread(supabase, workspaceId, ref).catch(() => {});
      });
  }

  // Coaching v2 (GET-83): score the customer call, then fire the after-call dispatch (inside scoreCall).
  if (externals.length && transcriptText && transcriptText.length >= 200) {
    scoreCall({
      supabase, workspaceId,
      transcript:  extractionText,
      repUserId:   meetingOwnerUserId ?? null,
      entityId:    externals[0]?.contactId ?? null,
      meetingId:   noteId,
      source,
      occurredAt,
      // The call page (GET-236): filed on the account, linked back to the recording.
      title,
      sourceUrl:        webUrl,
      accountEntityId:  externals[0]?.companyId || externals[0]?.contactId || null,
      mentionEntityIds: externals.map(e => e.contactId),
      sourceRef:        `source://${source}/${noteId}`,
      contacts,
      recorder,
      namedSpeakers:    speakerNames.length > 0,
      repTalkShare,
      dispatch:         !onceOnly,
    }).catch(err => console.warn(`[${source}] call scoring failed`, err.message));
  }

  // Unresolved queue: a call that clearly had an external party we couldn't identify →
  // capture it so an agent can resolve it (which re-fires this handler with an entity).
  const ownerLc = (ownerEmail || '').toLowerCase();
  const nonHostEmails = [...new Set(attendees.map(p => (p.email || '').toLowerCase()).filter(e => e && e !== ownerLc))];
  const nonHostNames  = [...new Set([
    ...attendees.filter(p => (p.email || '').toLowerCase() !== ownerLc).map(p => p.name).filter(Boolean),
    ...speakerNames,
  ])];
  const externalExpected = nonHostEmails.length > 0 || nonHostNames.length > 0;

  // Same gate as fireflies.mjs, same reason: `logged` counts only NEW rows, so a
  // re-delivered note that is already linked to the right people reads as zero and
  // gets filed as unresolved. Gate on who it linked to.
  //
  // A call with nobody but the host on the invite (GET-444) — an ad-hoc sync, a co-founder call
  // started from Granola — resolves to no one, because the host is "us". It used to be dropped
  // without a trace: no meeting, no notes, no team insights. It is not auto-filed as internal
  // either, because a recorder's Granola also holds calls for other companies and a quick call
  // with a buyer looks the same. So it goes to the unresolved queue, where saying who was on it
  // (a teammate → an internal meeting; a buyer → their account) re-runs this handler.
  const hostOnly = !externalExpected && !!transcriptText;
  if (contacts.length === 0 && !resolveToEntityId && (externalExpected || hostOnly)) {
    await recordUnresolved(supabase, {
      ownerUserId: meetingOwnerUserId ?? null,
      workspaceId, source, kind: 'meeting', externalId: noteId,
      title, occurredAt, detectedNames: nonHostNames, detectedEmails: nonHostEmails,
      summary: summary || null, raw: { note_id: noteId },
    });
  } else if (contacts.length > 0 && resolveToEntityId) {
    await markUnresolvedResolved(supabase, { workspaceId, source, externalId: noteId, entityId: resolveToEntityId });
  }

  const linked = contacts.length;
  const sysSummary = linked === 0
    ? `${label} note received: ${title} — no contacts resolved (no matchable email or speaker name)`
    : `${label} note received: ${title} — ${linked} contact${linked === 1 ? '' : 's'} linked${logged < linked ? ` (${logged} new, ${linked - logged} already recorded)` : ''}`;
  await logSysEvent(supabase, {
    workspaceId, source, eventType: 'webhook_received',
    summary: sysSummary,
    metadata: { note_id: noteId, title, attendees: attendees.length, linked, logged, owner_user_id: meetingOwnerUserId ?? null },
  });

  return { logged };
}
