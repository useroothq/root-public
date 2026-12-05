// The meeting bot's inbound webhook (GET-1092). Recall sends every workspace's events to one URL, so
// the workspace comes from our own meeting_recordings row, found by bot id, never from the payload.
//
//   bot.*            the row's status, so a missed call shows in Settings (GET-1097)
//   recording.done   ask Recall for the transcript
//   transcript.done  fetch it, then the same pipeline as every note-taker
//
// Like a Fireflies or Granola webhook, the event only names the thing: the text is fetched. Never log
// a body, a header or a transcript here: ids, event names and outcomes only.

import crypto from 'node:crypto';
import {
  getSupabaseClient, saveDocument, attributeRelationship, isEntityInternal,
} from '@useroothq/core';
import {
  recallClient, recallConfig, meetingBotStore, statusForBotEvent, statusMayMove, transcriptLines,
  recordingMinutes, failureLabel, removeBot, isRefused,
} from '@useroothq/core/features';
import { logActivity } from '../../utils/activity.mjs';
import { extractMeetingSignals } from '../../signals/index.mjs';
import { summarizeInternalMeeting } from '../../signals/meetingSummary.mjs';
import { scoreCall, recordSecondRecording } from '../../signals/callScore.mjs';
import { resolveMeetingContacts, sameMeetingAlreadyLogged } from '../../utils/resolveMeeting.mjs';
import { writeEvidenceFile, normalizeMeeting } from '../../lib/evidence/index.mjs';
import { holdDelivery, markProcessed, markRetry } from '../../utils/webhookInbox.mjs';
import { logSysEvent } from '../../utils/systemLog.mjs';

const REPLAY_WINDOW_S = 300;
/** Past this an ingest claim belongs to a process that died. Longer than an ingest takes. */
const CLAIM_STALE_MS = 15 * 60_000;
/** When a held delivery is retried if its work never reported back. Longer than an ingest takes too. */
const HELD_RETRY_MS = 20 * 60_000;
/** The bot is on a call, or about to be. Anything else from a refused row is the call's aftermath. */
const ON_THE_CALL = new Set([
  'bot.joining_call', 'bot.in_waiting_room', 'bot.in_call_not_recording', 'bot.recording_permission_allowed', 'bot.in_call_recording',
]);

const PIPELINE = {
  saveDocument, attributeRelationship, isEntityInternal, logActivity, extractMeetingSignals,
  summarizeInternalMeeting, scoreCall, recordSecondRecording, resolveMeetingContacts,
  sameMeetingAlreadyLogged, writeEvidenceFile, normalizeMeeting, logSysEvent,
};

/**
 * Standard Webhooks: HMAC-SHA256 over `${id}.${timestamp}.${rawBody}`, keyed with the base64 after
 * `whsec_`. Fails closed: unlike a note-taker's optional secret, a missing part is a rejection.
 */
export function verifyRecallSignature(secret, rawBody, id, timestamp, signatureHeader, now = Date.now()) {
  if (!secret || !rawBody || !id || !timestamp || !signatureHeader) return false;
  const ts = Number(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > REPLAY_WINDOW_S) return false;
  const key = Buffer.from(secret.startsWith('whsec_') ? secret.slice(6) : secret, 'base64');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.`).update(rawBody).digest();
  return String(signatureHeader).split(' ').some(part => {
    const [version, sig] = part.split(',');
    if (version !== 'v1' || !sig) return false;
    const given = Buffer.from(sig, 'base64');
    return given.length === expected.length && crypto.timingSafeEqual(given, expected);
  });
}

async function rowForBot(supabase, botId, workspaceId = null) {
  if (!botId) return null;
  let q = supabase.from('meeting_recordings').select('*').eq('recall_bot_id', botId);
  if (workspaceId) q = q.eq('workspace_id', workspaceId);
  // A failed read is not an unknown bot: throwing gets a 5xx, so Recall delivers it again.
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(`recall_row_lookup: ${error.message}`);
  return data ?? null;
}

/**
 * The row for an event, and whether its bot is one we meant to send. A bot our row doesn't name (a
 * create whose answer was lost, or a replaced bot that wouldn't go) carries the row's id in the
 * metadata we gave it: a signed delivery of our own value, still checked against the workspace.
 * -> { row } | { row, stray: true } | {}
 */
async function rowForEvent(supabase, payload, workspaceId = null) {
  const bot = payload?.data?.bot;
  const row = await rowForBot(supabase, bot?.id, workspaceId);
  if (row) return { row };
  const intentId = bot?.metadata?.intent_id;
  if (!bot?.id || !intentId) return {};
  let q = supabase.from('meeting_recordings').select('*').eq('id', intentId);
  if (workspaceId) q = q.eq('workspace_id', workspaceId);
  const { data, error } = await q.maybeSingle();
  if (error) throw new Error(`recall_row_lookup: ${error.message}`);
  if (!data) return {};
  if (data.recall_bot_id) return { row: data, stray: true };
  const { error: adoptError } = await supabase.from('meeting_recordings')
    .update({ recall_bot_id: bot.id }).eq('id', data.id).is('recall_bot_id', null);
  if (adoptError) throw new Error(`recall_row_adopt: ${adoptError.message}`);
  return { row: { ...data, recall_bot_id: bot.id } };
}

/**
 * Take the row for ingest, once. A claim another process holds throws, so the retry comes back; one
 * old enough to mean that process died is taken over, which is how a crash mid-ingest finishes.
 */
async function claimIngest(supabase, row) {
  const claim = () => supabase.from('meeting_recordings').update({ processed_at: new Date().toISOString() }).eq('id', row.id);
  const { data, error } = await claim().is('processed_at', null).select('id');
  if (error) throw new Error(`recall_claim: ${error.message}`);
  if (data?.length) return;
  const stale = new Date(Date.now() - CLAIM_STALE_MS).toISOString();
  const { data: taken, error: takeError } = await claim().lt('processed_at', stale).select('id');
  if (takeError) throw new Error(`recall_claim: ${takeError.message}`);
  if (!taken?.length) throw new Error('recall_ingest_in_progress');
}

async function releaseIngest(supabase, row) {
  await supabase.from('meeting_recordings').update({ processed_at: null }).eq('id', row.id);
}

/** Recall no longer has it, or it's deleted now: either way nothing of this call stays there. */
async function purgeMedia(recall, botId) {
  await recall.deleteBotMedia(botId).catch(e => { if (e?.status !== 404) throw e; });
}

/**
 * A call someone called off. A bot on it is taken off, whatever it recorded is deleted, and nothing
 * reaches the pipeline. Throwing brings the event back: this must not be dropped on a blip.
 */
async function refuseCall(store, recall, row, event, botId) {
  if (event === 'recording.done' || event === 'transcript.done' || event === 'bot.done') {
    await purgeMedia(recall, botId);
    if (row.status === 'removing') await store.update(row.id, { status: row.drop_to ?? 'cancelled', drop_to: null });
    return { refused: true };
  }
  if (!ON_THE_CALL.has(event)) return { refused: true };
  if (!await removeBot(recall, botId)) throw new Error('recall_remove_failed');
  if (row.status === 'removing') await store.update(row.id, { status: row.drop_to ?? 'cancelled', drop_to: null });
  return { refused: true };
}

async function markMissed(supabase, store, row, code, deps) {
  if (!statusMayMove(row.status, 'failed')) return;
  await store.update(row.id, { status: 'failed', failure_reason: code });
  await deps.logSysEvent(supabase, {
    workspaceId: row.workspace_id, source: 'recall', eventType: 'meeting_bot_failed',
    summary: `Meeting bot: ${failureLabel(code)} — ${row.title || 'Meeting'}`,
    metadata: { recording_id: row.id, code },
  });
}

/**
 * The finished call, through the note-taker pipeline: reprocessFathom's steps, with the invitees from
 * our row, so who is external is already known. Returns { logged } or { logged: 0, unmatched: true }.
 */
export async function reprocessRecall(supabase, workspaceId, { row, text, speakerNames, minutes, occurredAt }, deps = PIPELINE) {
  const meetingKey = row.recall_bot_id;
  const sourceRef = `source://recall/${meetingKey}`;
  const title = row.title || 'Meeting';
  const invitees = Array.isArray(row.attendees) ? row.attendees : [];
  const hostUserId = row.owner_user_id ?? null;
  const hostEmail = row.organizer_email ?? null;
  const notesContent = `———— Transcript ————\n\n${text}`;
  const attendees = invitees.filter(i => i.external !== false).map(i => ({ email: i.email, name: i.name }));
  // How far an earlier try got, so a retry finishes the rest: a duplicate activity reads as null from
  // logActivity, and saveDocument isn't idempotent.
  const progress = { contacts: {}, ...(row.ingest_progress ?? {}) };
  const saveProgress = async () => {
    const { error } = await supabase.from('meeting_recordings').update({ ingest_progress: progress }).eq('id', row.id);
    if (error) throw new Error(`recall_progress: ${error.message}`);
  };

  const contacts = await deps.resolveMeetingContacts(supabase, workspaceId, {
    startTime: occurredAt, title, attendees, organizerEmail: hostEmail, source: 'recall',
    speakerNames, createMissing: true,
  });
  // A pasted test link can match nobody. The words stay on the row rather than being lost.
  if (!contacts.length) {
    const { error } = await supabase.from('meeting_recordings').update({ transcript_text: text }).eq('id', row.id);
    if (error) throw new Error(`recall_unmatched: ${error.message}`);
    return { logged: 0, unmatched: true };
  }

  // A retry of our own half-done call isn't "another recording", whatever landed since.
  const started = Object.keys(progress.contacts).length > 0;
  const duplicate = !started && await deps.sameMeetingAlreadyLogged(supabase, workspaceId, {
    contactIds: contacts.map(c => c.id), occurredAt, externalIdPrefix: `recall_${meetingKey}_`,
  }).catch(() => false);
  if (duplicate) {
    await deps.recordSecondRecording(supabase, workspaceId, {
      source: 'recall', meetingId: meetingKey, title, url: null, contacts, occurredAt, notesContent,
      transcript: text, hostUserId, recorder: { email: hostEmail, userId: hostUserId },
      namedSpeakers: speakerNames.length > 0,
    });
    return { logged: 0, deduped: true };
  }

  let logged = 0;
  const externals = [];
  const internals = [];
  for (const contact of contacts) {
    const done = progress.contacts[contact.id] ?? {};
    if (!done.logged) {
      const result = await deps.logActivity(supabase, {
        workspaceId, contactId: contact.id, companyId: contact.company_id || null,
        type: 'meeting_held', source: 'recall', externalId: `recall_${meetingKey}_${contact.id}`,
        // No words from the call here. A timeline row reaches colleagues the transcript is closed to
        // (GET-286), and Recall gives us no recap: the call page's summary is written from the score.
        occurredAt, description: `Meeting: ${title}`, summary: null,
        // duration_minutes is what credits a meeting by its real length (readLedger's meetingMinutes).
        rawData: { title, meeting_id: meetingKey, invitees: invitees.map(i => i.email), duration_minutes: minutes ?? null },
        ownerUserId: hostUserId, suppressExtraction: true,
      });
      if (result) { logged++; done.activityId = result.id; }
      done.logged = true;
      progress.contacts[contact.id] = done;
      await saveProgress();
    }

    let internal = false;
    try { internal = await deps.isEntityInternal(supabase, workspaceId, contact.id); }
    catch { /* on failure treat as external — losing signal is worse */ }
    if (internal) internals.push(contact.id);
    else {
      externals.push({
        contactId: contact.id, activityId: done.activityId ?? null, companyId: contact.company_id || null,
        name: [contact.first_name, contact.last_name].filter(Boolean).join(' ') || contact.email,
      });
      if (hostUserId) {
        await deps.attributeRelationship(supabase, workspaceId, contact.id, hostUserId, { at: occurredAt })
          .catch(e => console.warn('[recall] attribute failed', e.message));
      }
    }

    if (done.notes) continue;
    await deps.saveDocument(supabase, workspaceId, {
      entityId: contact.id, type: 'meeting_notes', title: `Meeting notes — ${title}`, content: notesContent,
      date: occurredAt, source: 'recall',
      meta: {
        source_ref: sourceRef, meeting_id: meetingKey, url: null, owner_user_id: hostUserId,
        attendee_emails: invitees.map(i => String(i.email).toLowerCase().trim()).filter(Boolean),
      },
    });
    if (!internal && hostUserId) {
      const ev = deps.normalizeMeeting({ title, recap: null, transcript: text, url: sourceRef });
      await deps.writeEvidenceFile(supabase, {
        workspaceId, ownerUserId: hostUserId, entityId: contact.id, companyId: contact.company_id || null,
        type: 'meeting', source: 'recall', dedupKey: ev.dedupKey, sourceRef, occurredAt, title: ev.title, markdown: ev.markdown,
      });
    }
    done.notes = true;
    await saveProgress();
  }

  const nameOf = (c) => [c.first_name, c.last_name].filter(Boolean).join(' ');
  if (!progress.extracted) {
    if (externals.length) {
      await deps.extractMeetingSignals({
        sourceRef, supabase, workspaceId, participants: externals, summary: text, source: 'recall', occurredAt, title, ownerUserId: hostUserId,
        ourNames: contacts.filter(c => internals.includes(c.id)).map(nameOf).filter(Boolean),
      });
    } else if (internals.length) {
      await deps.summarizeInternalMeeting({
        supabase, workspaceId, transcript: text, title, occurredAt, sourceRef, sourceSystem: 'recall',
        subjectEntityId: internals[0],
        participants: contacts.filter(c => internals.includes(c.id)).map(nameOf).filter(Boolean),
        participantIds: internals,   // whose call it is (GET-1806)
      });
    }
    progress.extracted = true;
    await saveProgress();
  }

  if (!progress.scored && externals.length && text.length >= 200) {
    await deps.scoreCall({
      supabase, workspaceId, transcript: text, repUserId: hostUserId, entityId: externals[0].contactId,
      meetingId: meetingKey, source: 'recall', occurredAt, title, sourceUrl: null,
      accountEntityId: externals[0].companyId || externals[0].contactId,
      mentionEntityIds: externals.map(e => e.contactId), sourceRef, contacts,
      recorder: { email: hostEmail, userId: hostUserId }, namedSpeakers: speakerNames.length > 0,
    });
    progress.scored = true;
    await saveProgress();
  }

  await deps.logSysEvent(supabase, {
    workspaceId, source: 'recall', eventType: 'webhook_received',
    summary: `Meeting recording: ${title} — ${logged} contact${logged === 1 ? '' : 's'} updated`,
    metadata: { title, logged },
  });
  return { logged };
}

async function ingestTranscript(supabase, store, client, row, deps, fetchFn) {
  if (row.status === 'done' || (row.status === 'failed' && row.processed_at)) return { replay: true };
  if (!row.recall_recording_id) throw new Error('recall_transcript_before_recording');
  await claimIngest(supabase, row);
  try {
    const recording = await client.getRecording(row.recall_recording_id);
    const url = recording?.media_shortcuts?.transcript?.data?.download_url;
    if (!url) throw new Error('recall_transcript_url_missing');
    // A pre-signed URL: no Authorization header (Recall's docs say not to send one).
    const res = await fetchFn(url);
    if (!res.ok) throw new Error(`recall_transcript_download_${res.status}`);
    const { text, speakerNames } = transcriptLines(await res.json());
    const minutes = recordingMinutes(recording);
    if (!text) {
      await markMissed(supabase, store, row, 'empty_transcript', deps);
      return { empty: true };
    }
    const result = await reprocessRecall(supabase, row.workspace_id, {
      row, text, speakerNames, minutes, occurredAt: recording?.started_at || row.start_at,
    }, deps);
    await store.update(row.id, { status: 'done', failure_reason: null, duration_minutes: minutes });
    return result;
  } catch (e) {
    await releaseIngest(supabase, row);
    throw e;
  }
}

/**
 * One Recall event for one workspace: what the webhook calls after answering, and what the retry
 * worker calls with a stored payload. Throwing queues it for retry; a repeat is harmless.
 */
export async function handleRecallEvent(supabase, workspaceId, payload, {
  deps = PIPELINE, client = null, fetch: fetchFn = globalThis.fetch,
} = {}) {
  const config = client ? null : recallConfig();
  const recall = client ?? (config ? recallClient(config) : null);
  if (!recall) return { ignored: 'not_configured' };

  const event = String(payload?.event ?? '');
  const botId = payload?.data?.bot?.id;
  const { row, stray } = await rowForEvent(supabase, payload, workspaceId);
  if (!row) return { ignored: 'unknown_bot' };
  const store = meetingBotStore(supabase);

  if (stray) {
    if (ON_THE_CALL.has(event) && !await removeBot(recall, botId)) throw new Error('recall_remove_failed');
    if (event === 'recording.done' || event === 'bot.done') await purgeMedia(recall, botId);
    return { ignored: 'stray_bot' };
  }
  if (isRefused(row.status)) return refuseCall(store, recall, row, event, botId);

  if (event === 'bot.done') {
    if (row.recall_recording_id) return { status: row.status };
    const bot = await recall.getBot(botId);
    if (bot?.recordings?.length) return { status: row.status };   // recording.done is on its way
    await markMissed(supabase, store, row, 'no_recording', deps);
    return { failed: true };
  }

  if (event === 'recording.done') {
    const recordingId = payload?.data?.recording?.id;
    if (!recordingId) throw new Error('recall_recording_id_missing');
    if (row.recall_recording_id === recordingId) return { replay: true };
    // A retry after a crash between these two lines mustn't pay for a second transcript.
    const recording = await recall.getRecording(recordingId);
    if (!recording?.media_shortcuts?.transcript) await recall.createTranscript(recordingId);
    await store.update(row.id, { recall_recording_id: recordingId, status: 'transcribing' });
    return { transcribing: true };
  }
  if (event === 'transcript.done') return ingestTranscript(supabase, store, recall, row, deps, fetchFn);
  if (event === 'recording.failed' || event === 'transcript.failed') {
    await markMissed(supabase, store, row, payload?.data?.data?.sub_code || event.replace('.', '_'), deps);
    return { failed: true };
  }

  const status = statusForBotEvent(event);
  if (!status) return { ignored: 'event' };
  if (status === 'failed') {
    const code = payload?.data?.data?.sub_code
      || (event === 'bot.recording_permission_denied' ? 'recording_permission_denied' : 'bot_fatal');
    await markMissed(supabase, store, row, code, deps);
    return { failed: true };
  }
  if (statusMayMove(row.status, status)) await store.update(row.id, { status });
  return { status };
}

/**
 * The route. Answers before the work, because Recall gives a delivery 15 seconds and a transcript
 * takes longer, so the delivery is stored first: a process that dies in the work leaves it pending
 * for the retry worker, and one that can't be stored gets a 5xx and comes again.
 */
export async function handleRecall(req, res, {
  secret = process.env.RECALL_WEBHOOK_VERIFICATION_SECRET, supabase = null, handle = handleRecallEvent,
} = {}) {
  const valid = verifyRecallSignature(
    secret, req.rawBody, req.headers['webhook-id'], req.headers['webhook-timestamp'], req.headers['webhook-signature'],
  );
  if (!valid) return res.status(401).json({ error: 'invalid_signature' });

  const db = supabase ?? getSupabaseClient();
  const { row } = await rowForEvent(db, req.body);
  if (!row) return res.json({ ok: true, ignored: true });

  const workspaceId = row.workspace_id;
  let held;
  try {
    held = await holdDelivery(db, { workspaceId, source: 'recall', req, retryAfterMs: HELD_RETRY_MS });
  } catch (err) {
    console.error(`[WEBHOOK/recall] event=${req.body?.event} recording=${row.id} not stored: ${String(err?.message).slice(0, 200)}`);
    return res.status(503).json({ error: 'try_again' });
  }
  res.json({ ok: true });

  try {
    await handle(db, workspaceId, req.body);
    await markProcessed(db, held);
  } catch (err) {
    console.error(`[WEBHOOK/recall] event=${req.body?.event} recording=${row.id} queued for retry: ${String(err?.message).slice(0, 200)}`);
    await markRetry(db, { id: held, attempts: 0, source: 'recall', workspace_id: workspaceId }, err);
  }
}
