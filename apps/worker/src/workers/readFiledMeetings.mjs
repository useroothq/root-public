// Read the meetings a sync filed (GET-1087). Extraction only.
//
// A backfill used to replay the notetakers to read a meeting: list every transcript at the source,
// resolve each room again, create whoever it could not match. After a sync all of that is done and
// filed, so this starts from the filed rows instead. The people are the ones on the rows, the words
// are the document the sync kept, and nothing new can appear. The source is asked only for a meeting
// whose document is missing, by that meeting's id.
//
// Reads are once per meeting: the ledger says what was read before (so a stopped job carries on),
// and extractMeetingSignals checks again with onceOnly. Billing is untouched: the read ledger bills
// the claims these reads write, and a read on someone's own plan is stamped own_model at the door.

import { engineV2Live, readWithEngineV2, v2CannotRead } from '../signals/engineV2Live.mjs';
import { readFinished } from '../utils/readFinished.mjs';
import { isEntityInternal, loadFiledMeetingRows, loadReadMeetingRefs, unreadFiledMeetings, filedMeetingId } from '@useroothq/core';
import { extractMeetingSignals, loadSubject } from '../signals/index.mjs';
import { summarizeInternalMeeting } from '../signals/meetingSummary.mjs';
import { scoreCall } from '../signals/callScore.mjs';
import { parseActionItems, recordActionItems } from '../utils/actionItems.mjs';
import { fetchWisprText } from '../webhooks/handlers/wispr.mjs';
import { buildGranolaTranscript, fetchGranolaNote, fetchGranolaTranscript, getGranolaConnections } from '../webhooks/handlers/granola.mjs';
import { buildTranscriptText, fetchFirefliesTranscript, getFirefliesApiKey } from '../webhooks/handlers/fireflies.mjs';

const DEFAULT_CONCURRENCY = 3;
const GUARD_EVERY = 10;

/** Concurrency across independent account lanes during historical reads (BACKFILL_READ_CONCURRENCY, 1..16, default 3). */
export function backfillReadConcurrency(value = process.env.BACKFILL_READ_CONCURRENCY) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, 16) : DEFAULT_CONCURRENCY;
}

/**
 * Group unread meetings into per-account lanes so independent accounts run in parallel while
 * meetings for the same account always run sequentially, oldest first (preserving accountState
 * continuity: story, open facts, and promises). Lanes are ordered most-recently-active first. Pure.
 */
export function groupAccountLanes(entries, companyByEntity = new Map()) {
  const lanes = new Map();
  for (const entry of entries) {
    const [ref, rows] = entry;
    const entityIds = [...new Set((rows ?? []).map(r => r?.entity_id).filter(Boolean))];
    const companyId = entityIds.map(id => companyByEntity.get(id)).find(Boolean) ?? null;
    const key = companyId ? `co:${companyId}` : (entityIds[0] ? `ent:${entityIds[0]}` : `ref:${ref}`);
    if (!lanes.has(key)) lanes.set(key, []);
    lanes.get(key).push(entry);
  }
  const out = [];
  for (const [key, items] of lanes) {
    // Oldest → newest within the account so Call 2 sees Call 1's state, facts, and promises.
    items.sort(([, a], [, b]) => String(a[0]?.observed_at ?? '').localeCompare(String(b[0]?.observed_at ?? '')));
    const latest = String(items[items.length - 1]?.[1]?.[0]?.observed_at ?? '');
    out.push({ key, latest, items });
  }
  // Most recently active accounts start first.
  out.sort((a, b) => b.latest.localeCompare(a.latest));
  return out;
}

async function loadCompanyByEntity(supabase, workspaceId, entries) {
  const ids = [...new Set(entries.flatMap(([, rows]) => (rows ?? []).map(r => r?.entity_id).filter(Boolean)))];
  const map = new Map();
  if (!ids.length) return map;
  try {
    for (let i = 0; i < ids.length; i += 200) {
      const q = supabase.from('contacts').select('id, company_id').eq('workspace_id', workspaceId);
      if (typeof q?.in !== 'function') return map;
      const { data } = await q.in('id', ids.slice(i, i + 200));
      for (const c of data ?? []) if (c?.id && c?.company_id) map.set(c.id, c.company_id);
    }
  } catch { /* best-effort: falls back to entity_id lane */ }
  return map;
}
const THIN = 200;   // scoreCall's own floor: under this a document holds no real transcript
const TRANSCRIPT_SEPARATOR = '———— Transcript ————';
const ROW_COLUMNS = 'id, entity_id, source, external_id, observed_at, owner_user_id, title:value->>description, summary:value->>summary, url:raw->>url, transcript_url:raw->>transcript_url';

/** The transcript under a document's digest, or all of it when it has no digest. Pure. */
export function transcriptOf(text) {
  const at = String(text ?? '').indexOf(TRANSCRIPT_SEPARATOR);
  return at === -1 ? String(text ?? '') : String(text).slice(at + TRANSCRIPT_SEPARATOR.length).trim();
}

/** A Fireflies digest's action items, which a sync files and does not record. Pure. */
export function actionItemsOf(text) {
  const m = /(?:^|\n)Action items:\n([\s\S]*?)(?:\n\nKeywords:|\n\n———— Transcript|$)/.exec(String(text ?? ''));
  return m?.[1]?.trim() || null;
}

/**
 * Is this meeting one a person's own read covers? Theirs by host. A meeting nobody could place
 * belongs to whoever connected the notetaker that recorded it, the same scope the old replay had.
 * A teammate's call stays out. Pure.
 */
export function meetingIsTheirs(rows, ownerUserId, ownSources) {
  if (!ownerUserId) return true;
  if (rows.some(r => r.owner_user_id === ownerUserId)) return true;
  return rows.every(r => !r.owner_user_id) && ownSources.has(rows[0]?.source);
}

async function ownNotetakers(supabase, workspaceId, ownerUserId) {
  if (!ownerUserId) return new Set();
  const { data } = await supabase.from('workflow_provider_connections')
    .select('workflow_providers!inner(name)').eq('workspace_id', workspaceId).eq('owner_user_id', ownerUserId);
  return new Set((data ?? []).map(c => c.workflow_providers?.name).filter(Boolean));
}

/** The longest document the sync kept for this meeting, or null. */
async function filedDocument(supabase, workspaceId, ref) {
  const { data } = await supabase.from('claims').select('value')
    .eq('workspace_id', workspaceId).like('property', 'note.%').is('invalid_at', null)
    .eq('value->metadata->>source_ref', ref).limit(10);
  return (data ?? []).map(d => String(d.value?.content ?? '')).sort((a, b) => b.length - a.length)[0] || null;
}

/**
 * The meeting's words from the source, by id: the one thing a read may still ask for. Null when the
 * source can't say. Fathom's API has no read by meeting (a transcript comes with its list), so a
 * Fathom meeting with no document is read from its recap, kept on the row.
 */
export async function fetchMeetingText(supabase, workspaceId, source, id) {
  if (source === 'fireflies') {
    const key = await getFirefliesApiKey(supabase, workspaceId);
    const t = key ? await fetchFirefliesTranscript(id, key) : null;
    return t ? [t.summary?.overview, buildTranscriptText(t.sentences)].filter(Boolean).join('\n\n') || null : null;
  }
  if (source === 'granola') {
    for (const { apiKey } of await getGranolaConnections(supabase, workspaceId)) {
      const note = await fetchGranolaNote(id, apiKey).catch(() => null);
      if (!note) continue;
      const inline = Array.isArray(note.transcript) && note.transcript[0] !== 'TRANSCRIPT_TOO_LARGE' ? note.transcript : [];
      const items = inline.length ? inline : await fetchGranolaTranscript(id, apiKey).catch(() => []);
      return buildGranolaTranscript(items, note.owner?.name || null).text || note.summary_markdown || note.summary_text || null;
    }
  }
  if (source === 'wispr') return fetchWisprText(supabase, workspaceId, id);
  return null;
}

/** What to read for this meeting: its document, else the source, else the recap on the row. */
export async function meetingText(supabase, workspaceId, ref, rows, { fetchText = fetchMeetingText } = {}) {
  const doc = await filedDocument(supabase, workspaceId, ref);
  if (doc && doc.length >= THIN) return doc;
  const fetched = await fetchText(supabase, workspaceId, rows[0].source, filedMeetingId(rows[0])).catch(() => null);
  const recap = rows.map(r => r.summary).filter(Boolean).sort((a, b) => b.length - a.length)[0] ?? null;
  return [fetched, doc, recap].filter(Boolean).sort((a, b) => b.length - a.length)[0] ?? null;
}

async function room(supabase, workspaceId, rows) {
  const externals = [], internals = [], contacts = [];
  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.entity_id)) continue;
    seen.add(row.entity_id);
    const who = await loadSubject(supabase, row.entity_id, '', { retries: 0 });
    if (!who) continue;
    contacts.push({ ...who, id: row.entity_id });
    const name = who.name ?? ([who.first_name, who.last_name].filter(Boolean).join(' ') || who.email);
    if (await isEntityInternal(supabase, workspaceId, row.entity_id).catch(() => false)) internals.push({ id: row.entity_id, name });
    else externals.push({ contactId: row.entity_id, activityId: row.id, name, company: who.company ?? null, companyId: who.company_id ?? null });
  }
  return { externals, internals, contacts };
}

async function markConversationSkipped(supabase, workspaceId, ref, reason) {
  try {
    await supabase.from('conversations')
      .update({ read_status: 'skipped', read_error: reason, updated_at: new Date().toISOString() })
      .eq('workspace_id', workspaceId).eq('ref', ref).eq('read_status', 'unread');
  } catch { /* best-effort */ }
}

/** One meeting, everything live ingest would have read from it. False when there was nothing to read. */
async function readMeeting(supabase, workspaceId, ref, rows, deps, reader = null, onceOnly = true) {
  const { source, observed_at: occurredAt, owner_user_id: owner = null, title, url, transcript_url } = rows[0];
  const text = await meetingText(supabase, workspaceId, ref, rows, deps);
  if (!text) {
    await markConversationSkipped(supabase, workspaceId, ref, 'no_transcript');
    return false;
  }
  const { externals, internals, contacts } = await (deps.room ?? room)(supabase, workspaceId, rows);
  const ourNames = internals.map(p => p.name).filter(Boolean);
  const extract = deps.extract ?? extractMeetingSignals;
  // memory (GET-1152): whose memory this call is. The person whose read it is; a workspace read
  // takes the host on the rows. Without one the mention rows would have no reader.
  const memoryOwner = reader ?? owner ?? null;
  const since = new Date().toISOString();
  if (externals.length) {
    // Engine v2 when it can read the call (GET-1174): a transcript. The old reader otherwise, and in tests.
    const v2 = !deps.extract && engineV2Live()
      ? await (deps.readV2 ?? readWithEngineV2)(supabase, workspaceId, { sourceRef: ref, title, occurredAt, source, text,
        contactIds: [...externals.map(e => e.contactId), ...internals.map(p => p.id)], force: !onceOnly })
      : null;
    if (v2?.unread) return false;
    if (!v2 || v2CannotRead(v2)) {
      await extract({ onceOnly, sourceRef: ref, supabase, workspaceId, participants: externals, summary: text, source, occurredAt, ourNames, title,
        ownerUserId: memoryOwner, internalIds: internals.map(p => p.id) });   // memory (GET-1152)
    }
  } else if (internals.length) {
    await (deps.summarize ?? summarizeInternalMeeting)({
      supabase, workspaceId, transcript: text, title: title || 'Meeting', occurredAt, sourceRef: ref, sourceSystem: source,
      subjectEntityId: internals[0].id, participants: ourNames,
      ownerUserId: memoryOwner, participantIds: internals.map(p => p.id),   // memory (GET-1152)
    });
    // Engine v2 reads an internal call too (GET-1174); its frame keeps it off the sales signals.
    const v2 = !deps.summarize && engineV2Live()
      ? await (deps.readV2 ?? readWithEngineV2)(supabase, workspaceId, { sourceRef: ref, title, occurredAt, source, text, contactIds: internals.map(p => p.id), force: !onceOnly })
      : null;
    if (v2?.unread) return false;
  } else {
    await markConversationSkipped(supabase, workspaceId, ref, 'no_participants');
    return false;
  }
  const transcript = transcriptOf(text);
  if (externals.length && transcript.length >= THIN) {
    await (deps.score ?? scoreCall)({
      supabase, workspaceId, transcript, repUserId: owner, entityId: externals[0].contactId, meetingId: filedMeetingId(rows[0]),
      source, occurredAt, title: title || 'Meeting', sourceUrl: transcript_url || url || null,
      accountEntityId: externals[0].companyId || externals[0].contactId, mentionEntityIds: externals.map(e => e.contactId),
      sourceRef: ref, contacts, recorder: { email: null, userId: owner }, namedSpeakers: /^[^:\n]{2,60}:/m.test(transcript),
      dispatch: false,   // history: no after-call runs for a call that ended months ago
    });
  }
  const items = source === 'fireflies' && externals.length ? parseActionItems(actionItemsOf(text)) : [];
  if (items.length) {
    await (deps.actionItems ?? recordActionItems)(supabase, {
      workspaceId, entityId: contacts[0].id, contact: contacts[0], items, source, sourceId: filedMeetingId(rows[0]), occurredAt,
    }).catch(() => {});
  }
  // Read to the end (GET-1174): stamped, so neither a backfill nor the retry sweep reads it again.
  await (deps.finished ?? readFinished)(supabase, workspaceId, { ref, entityId: externals[0]?.contactId ?? internals[0]?.id, source, since }).catch(() => {});
  return true;
}

/** Read every unread filed meeting in the window, newest first. Returns counts. */
// `refs` reads only those meetings, and `onceOnly: false` reads them even though a document cites
// them: the retry sweep's live reads cut short (GET-1174), which only it finds.
export async function readFiledMeetings(supabase, workspaceId, { days = 90, ownerUserId = null, excludeOwners = null, guard = async () => {}, onProgress = null, concurrency = backfillReadConcurrency(), deps = {}, refs = null, onceOnly = true, dryRun = false } = {}) {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const [filed, readRefs, ownSources, excluded] = await Promise.all([
    (deps.loadRows ?? loadFiledMeetingRows)(supabase, workspaceId, since, ROW_COLUMNS),
    (deps.loadRead ?? loadReadMeetingRefs)(supabase, workspaceId),
    ownNotetakers(supabase, workspaceId, ownerUserId),
    // The people reading on their own plan (GET-1307), with their notetakers: their runner reads their calls.
    Promise.all([...(excludeOwners ?? [])].map(async (o) => [o, await (deps.ownNotetakers ?? ownNotetakers)(supabase, workspaceId, o)])),
  ]);
  const entries = [...unreadFiledMeetings(filed, refs ? new Set() : readRefs).entries()]
    .filter(([ref]) => !refs || refs.has(ref))
    .filter(([, rows]) => meetingIsTheirs(rows, ownerUserId, ownSources))
    .filter(([, rows]) => !excluded.some(([o, src]) => meetingIsTheirs(rows, o, src)));
  const stats = { total: entries.length, done: 0, read: 0, failed: 0, skipped: 0 };
  // What would be read, and nothing read: the runner's waiting count (GET-1306).
  if (dryRun) return stats;
  const companyByEntity = await (deps.loadCompanyByEntity ?? loadCompanyByEntity)(supabase, workspaceId, entries);
  const lanes = groupAccountLanes(entries, companyByEntity);
  const report = () => Promise.resolve(onProgress?.({ ...stats })).catch(() => {});
  await report();
  let sinceGuard = 0, stop = null;
  await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), Math.max(1, lanes.length)) }, async () => {
    while (!stop && lanes.length) {
      const lane = lanes.shift();
      if (!lane) break;
      for (const [ref, rows] of lane.items) {
        if (stop) break;
        if (++sinceGuard > GUARD_EVERY) {
          sinceGuard = 0;
          try { await guard('meetings'); } catch (err) { stop = err; break; }   // the job pauses, nothing is lost
        }
        try {
          if (await readMeeting(supabase, workspaceId, ref, rows, deps, ownerUserId, onceOnly)) stats.read++;   // memory (GET-1152): whose read
          else stats.skipped++;
        } catch (err) {
          stats.failed++;
          console.error(`[READ_FILED] ${workspaceId} ${ref} failed:`, err?.message || err);
        }
        stats.done++;
        await report();
      }
    }
  }));
  if (stop) throw stop;
  console.log(`[READ_FILED] ${workspaceId} ${days}d ${JSON.stringify(stats)}`);
  return stats;
}
