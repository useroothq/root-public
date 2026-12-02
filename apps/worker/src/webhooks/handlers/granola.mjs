// Granola webhook handler.
//
// IMPORTANT: like Fireflies, a Granola webhook is only a notification — it names a
// note (note.generated / note.edited / note.access_granted) but does NOT carry the
// transcript. The body looks like:
//   { "type": "note.generated", "data": { "id": "not_abc123def45678" } }
// So we fetch the full note (GET /v1/notes/{id}?include=transcript) with a connected
// workspace key, then run the same meeting pipeline Fireflies/Fathom use: resolve
// attendees → contacts, log a meeting_held activity per external attendee, save the
// notes document + evidence file, extract signals once for the whole room.
//
// Signature: Granola signs deliveries with the Standard Webhooks scheme (HMAC-SHA256
// over `${webhook-id}.${webhook-timestamp}.${body}`, secret base64, optionally
// whsec_-prefixed) — identical to Fathom, verified in-handler against the per-connection
// signing secret stored on connect. Webhooks are Business/Enterprise-only; on other
// plans nothing is registered and the poller (pollers/granola.mjs) is the ingest path,
// re-using reprocessGranola below.

import { getSupabaseClient } from '@useroothq/core';
import { ingestRecordedMeeting } from '../recordedMeeting.mjs';
import { enqueueForRetry } from '../../utils/webhookInbox.mjs';
import { logSysEvent } from '../../utils/systemLog.mjs';
import { decrypt } from '../../utils/encryption.mjs';
import { verifyStandardWebhook, UNREADABLE_KEY } from '../standardWebhook.mjs';
import { inboundAllowed } from '../inboundGate.mjs';

const GRANOLA_BASE = 'https://public-api.granola.ai/v1';

// Granola keys are personal — each rep connects their own, so a workspace can hold
// several Granola connections. We load them all: any one whose key can see the note
// is the one we fetch with, and any one whose signing secret validates the delivery
// is the one that signed it. Returns { apiKey, signingKey, ownerUserId }[].
export async function getGranolaConnections(supabase, workspaceId, { withoutApiKey = false } = {}) {
  const { data: provider } = await supabase
    .from('workflow_providers').select('id').eq('name', 'granola').maybeSingle();
  if (!provider?.id) return [];
  const { data } = await supabase
    .from('workflow_provider_connections')
    .select('encrypted_credentials, owner_user_id')
    .eq('workspace_id', workspaceId).eq('provider_id', provider.id)
    .order('created_at', { ascending: false });
  return (data || []).map(c => {
    let apiKey = null, signingKey = null;
    try { apiKey = decrypt(c.encrypted_credentials?.api_key) || null; } catch { /* skip */ }
    try { signingKey = c.encrypted_credentials?.webhook_signing_key ? decrypt(c.encrypted_credentials.webhook_signing_key) : null; } catch { signingKey = UNREADABLE_KEY; }
    return { apiKey, signingKey, ownerUserId: c.owner_user_id || null };
  }).filter(c => withoutApiKey || c.apiKey);
}

// Fetch a single note (with transcript inline). Returns the note object, null when the
// key can't see it (404/403 — try the next connection), throws on other errors so it
// goes to retry rather than silently dropping.
export async function fetchGranolaNote(noteId, apiKey) {
  const res = await fetch(`${GRANOLA_BASE}/notes/${encodeURIComponent(noteId)}?include=transcript`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  if (res.status === 404 || res.status === 403) return null;
  if (!res.ok) throw new Error(`granola_api_${res.status}`);
  return res.json().catch(() => null);
}

// Oversized transcripts come back as "TRANSCRIPT_TOO_LARGE" inline — pull them from the
// dedicated paginated endpoint. Bounded so a marathon call can't loop forever.
export async function fetchGranolaTranscript(noteId, apiKey) {
  const items = [];
  let cursor = null;
  for (let page = 0; page < 50; page++) {
    const url = new URL(`${GRANOLA_BASE}/notes/${encodeURIComponent(noteId)}/transcript`);
    if (cursor) url.searchParams.set('cursor', cursor);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${apiKey}` } });
    if (!res.ok) break;
    const d = await res.json().catch(() => ({}));
    const chunk = Array.isArray(d?.transcript) ? d.transcript : (Array.isArray(d?.items) ? d.items : []);
    items.push(...chunk);
    if (!d?.hasMore || !d?.cursor) break;
    cursor = d.cursor;
  }
  return items;
}

// Stitch Granola transcript items into a readable "Speaker: line" block + the set of
// distinct speaker names (the speaker-name resolution tier's input). A transcript item is
// { text, start_time, end_time, speaker } where speaker is a string, { name/display_name }, or —
// what Granola's desktop capture actually sends — { source: 'microphone'|'speaker',
// attribution: 'me'|'them' }: the recorder's own microphone vs everyone else's audio.
//
// Those lines used to come out with no label at all, so the call review could not tell the rep
// from the buyer and guessed names and roles (GET-236). Now "me" is the note's owner by name and
// "them" is "Them", and the timings give the rep's measured share of the talking.
export function buildGranolaTranscript(items, ownerName = null) {
  if (!Array.isArray(items) || !items.length) return { text: null, speakerNames: [], repTalkShare: null };
  const lines = [];
  const names = new Set();
  let meMs = 0, themMs = 0;
  for (const it of items) {
    const sp = it?.speaker;
    const side = sp && typeof sp === 'object'
      ? (sp.attribution === 'me' || sp.source === 'microphone' ? 'me'
        : sp.attribution === 'them' || sp.source === 'speaker' ? 'them' : null)
      : null;
    const named = typeof sp === 'string' ? sp.trim() : (sp?.name || sp?.display_name || '').trim();
    if (named && !/^speaker\s*\d*$/i.test(named)) names.add(named);
    const label = named || (side === 'me' ? (ownerName || 'Me') : side === 'them' ? 'Them' : '');
    const txt = String(it?.text || '').trim();
    if (txt) lines.push(label ? `${label}: ${txt}` : txt);
    const ms = Date.parse(it?.end_time) - Date.parse(it?.start_time);
    if (Number.isFinite(ms) && ms > 0) {
      if (side === 'me') meMs += ms;
      else if (side === 'them') themMs += ms;
    }
  }
  const text = lines.join('\n').trim().slice(0, 100_000) || null;
  const repTalkShare = meMs + themMs > 0 ? meMs / (meMs + themMs) : null;
  return { text, speakerNames: [...names], repTalkShare };
}

// Normalize Granola attendees/owner into {name,email}, deduped by email — same contract
// as the Fireflies handler's normalizer, kept local so the two can't drift.
function normalizeParticipants(attendees = [], ...extraEmails) {
  const out = new Map();
  const add = (email, name) => {
    const e = email ? String(email).toLowerCase().trim() : null;
    const n = name ? String(name).trim() : null;
    if (!e && !n) return;
    const key = e || `name:${n.toLowerCase()}`;
    const prev = out.get(key);
    out.set(key, { email: e || prev?.email || null, name: n || prev?.name || null });
  };
  for (const a of attendees || []) {
    if (!a) continue;
    if (typeof a === 'string') add(a, null);
    else add(a.email, a.name || a.display_name);
  }
  for (const e of extraEmails) if (e) add(e, null);
  return [...out.values()];
}

function pickOccurredAt(note) {
  const ce = note?.calendar_event || {};
  const candidate = ce.start_time || ce.start || ce.scheduled_start_time || ce.scheduled_at || note?.created_at;
  if (candidate) {
    const d = new Date(candidate);
    if (!isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

export async function reprocessGranola(supabase, workspaceId, body, { onceOnly = false } = {}) {
  body = body || {};
  const eventType = body.type || body.event || null;
  // The note id lives under a few shapes across webhook / poll / retry callers.
  const noteId = body?.data?.id || body?.data?.note_id || body?.note_id || body?.id || body?.note?.id || null;
  if (!noteId) throw new Error('note_id_required');

  // Agent-driven resolve (POST /v2/unresolved/:id/resolve re-fires with the chosen
  // contact) — attached in ADDITION to normal resolution, mirroring Fireflies.
  const resolveToEntityId = body?.resolveToEntityId || body?.resolve_to_entity_id || null;

  const connections = await getGranolaConnections(supabase, workspaceId);

  // Accept an already-hydrated note (webhook-retry of an enriched body); else fetch it
  // with whichever connected key can see it.
  let note = (body?.note && typeof body.note === 'object' && body.note.title !== undefined) ? body.note : null;
  let fetchKey = null;
  let recorderUserId = null;   // the teammate whose Granola key could see the note
  if (!note) {
    if (!connections.length) {
      await logSysEvent(supabase, {
        workspaceId, source: 'granola', eventType: 'webhook_received',
        summary:  `Granola event received (note ${noteId}) but Granola isn't connected here — connect it in Integrations to ingest notes`,
        metadata: { note_id: noteId, event_type: eventType, logged: 0, reason: 'no_connection' },
      });
      return { logged: 0, reason: 'no_connection' };
    }
    let lastErr = null;
    for (const c of connections) {
      try {
        const n = await fetchGranolaNote(noteId, c.apiKey);
        if (n) { note = n; fetchKey = c.apiKey; recorderUserId = c.ownerUserId; break; }
      } catch (err) { lastErr = err; }
    }
    if (!note) {
      // Every connected key threw (bad key / API down) → surface for retry.
      if (lastErr) throw lastErr;
      // Note is simply not visible to any connected key (test event, or belongs to a
      // rep who hasn't connected). Not an error — record and move on.
      await logSysEvent(supabase, {
        workspaceId, source: 'granola', eventType: 'webhook_received',
        summary:  `Granola event received (note ${noteId}) — no connected key can see it (likely a test event, or the owner hasn't connected Granola)`,
        metadata: { note_id: noteId, event_type: eventType, logged: 0, reason: 'note_not_found' },
      });
      return { logged: 0, reason: 'note_not_found' };
    }
  }

  const title      = note.title || note.calendar_event?.title || 'Untitled Meeting';
  const summary    = note.summary_markdown || note.summary_text || null;
  const ownerEmail = note.owner?.email || null;   // the rep whose Granola recorded it = host
  const webUrl     = note.web_url || null;
  const occurredAt = pickOccurredAt(note);

  // Transcript: inline unless too large, then pull it from the paginated endpoint.
  let transcriptItems = Array.isArray(note.transcript) ? note.transcript : [];
  const tooLarge = note.transcript === 'TRANSCRIPT_TOO_LARGE'
    || (transcriptItems.length === 1 && transcriptItems[0] === 'TRANSCRIPT_TOO_LARGE');
  if ((tooLarge || !transcriptItems.length) && (fetchKey || connections[0]?.apiKey)) {
    const key = fetchKey || connections[0].apiKey;
    transcriptItems = await fetchGranolaTranscript(noteId, key).catch(() => []);
  }
  const { text: transcriptText, speakerNames, repTalkShare } = buildGranolaTranscript(transcriptItems, note.owner?.name || null);

  // Attendees → {name,email}. Include the owner and the calendar organizer so the host
  // is present for exclusion; the shared layer enforces host exclusion + creation.
  const attendees = normalizeParticipants(
    note.attendees,
    ownerEmail,
    note.calendar_event?.organizer?.email,
  );

  return ingestRecordedMeeting(supabase, workspaceId, {
    source: 'granola', label: 'Granola', meetingId: noteId, title, summary, webUrl, occurredAt,
    transcriptText, speakerNames, repTalkShare, attendees, ownerEmail,
    organizerEmail: note.calendar_event?.organizer?.email || null,
    ownerName: note.owner?.name || null, recorderUserId, resolveToEntityId,
  }, { onceOnly });
}

export async function handleGranola(req, res, workspaceId) {
  const supabase = getSupabaseClient();

  // Signature verification (live deliveries only — retries trust the stored row).
  // Any connected rep's signing secret may have signed this delivery; env secret is a
  // self-host fallback. No secret anywhere → the URL's token, like the Fathom manual path.
  const conns = await getGranolaConnections(supabase, workspaceId, { withoutApiKey: true });
  const secrets = conns.map(c => c.signingKey).filter(Boolean);
  if (process.env.GRANOLA_WEBHOOK_SECRET) secrets.push(process.env.GRANOLA_WEBHOOK_SECRET);
  if (secrets.length) {
    const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);
    const valid = secrets.some(s => verifyStandardWebhook(
      s, rawBody,
      req.headers['webhook-id'],
      req.headers['webhook-timestamp'],
      req.headers['webhook-signature'],
    ));
    if (!valid) return res.status(401).json({ error: 'invalid_signature' });
  } else if (!inboundAllowed(req, 'granola', workspaceId)) {
    return res.status(401).json({ error: 'invalid_signature' });
  }

  try {
    const result = await reprocessGranola(supabase, workspaceId, req.body);
    return res.json({ ok: true, ...result });
  } catch (err) {
    console.error('[GRANOLA_WEBHOOK] processing failed, queuing for retry:', err.message);
    await enqueueForRetry(supabase, { workspaceId, source: 'granola', req, err });
    return res.status(200).json({ ok: true, queued: true });
  }
}
