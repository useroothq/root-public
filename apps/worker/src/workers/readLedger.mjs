// The read ledger: one record per conversation, stamped the moment we first read it (GET-510).
//
// A credit is one conversation read, and it is consumed WHEN IT IS READ. Email always knew that
// — its reader writes a noema.read marker per thread. Meetings and calls had no such record, so
// billing counted them by the date they HAPPENED: a backfill that read a few hundred Fellow and
// HubSpot meetings from last spring consumed nothing this month, on the page.
//
// Every reader already stamps what it writes with the conversation it came from
// (`source://fellow/<id>`, `source://ringcentral/<id>`, `source://hubspot/hubspot_meetings_<id>`).
// So rather than teaching each reader to keep a ledger, this sweeps new claims every fifteen
// minutes and writes one `noema.read` per conversation the first time a claim cites it — at that
// claim's time, with its credits. The dedup key makes it once per conversation, so a re-read
// never bills twice. Email is skipped: its reader writes its own.

import { getSupabaseClient, recordObservation } from '@useroothq/core';

const PAGE = 1000;
const FIRST_LOOKBACK_DAYS = 60;   // a workspace's first sweep reaches back this far
const MEETING_CREDITS = 3;        // 30 minutes, the measured median, at one credit per ten
const MEETING = new Set(['fellow', 'fireflies', 'granola', 'wispr', 'fathom', 'recall', 'otter', 'zoom', 'gong', 'chorus', 'meet']);
const CALL = new Set(['ringcentral', 'justcall', 'aircall', 'dialpad', 'openphone']);

/** What reading this conversation costs, or null when it is not a billable conversation. */
export function readCredits(sourceRef, meta = {}) {
  const m = /^source:\/\/([^/]+)\/(.+)$/.exec(String(sourceRef ?? ''));
  if (!m) return null;
  const [, system, id] = m;
  if (system === 'gmail') return null;                       // its reader keeps its own ledger
  let kind = MEETING.has(system) ? 'meeting' : CALL.has(system) ? 'call' : null;
  if (system === 'hubspot') kind = /meeting/.test(id) ? 'meeting' : /call/.test(id) ? 'call' : null;   // notes are free
  if (!kind) return null;
  if (kind === 'call') return { kind, system, credits: 1 };
  // A meeting's length when the reader recorded it (seconds or minutes), else the median.
  const raw = Number(meta.duration ?? meta.duration_minutes ?? NaN);
  const mins = Number.isFinite(raw) && raw > 0 ? (raw > 600 ? raw / 60 : raw) : null;
  return { kind, system, credits: mins ? Math.max(1, Math.ceil(mins / 10)) : MEETING_CREDITS };
}

/**
 * The ledger row for one read. `api_key_id` says which API key caused it (API plan E6, GET-620):
 * the key that wrote the claim that first cited the conversation (recordObservations stamps
 * `metadata.api_key_id` on claims written through a key), or null when that claim came from an
 * integration, the worker or the app. Always present, null included, so a read written from here
 * on is told apart from one written before keys were stamped (no field: cause unknown).
 */
export function readValue(claim, bill) {
  const key = claim?.meta?.api_key_id;
  return {
    source_ref: claim.ref, kind: bill.kind, credits: bill.credits, read_at: claim.valid_from,
    // When the conversation happened (GET-1795): a read long after it is the history backfill,
    // which the conversations meter does not count.
    ...(claim?.said_at ? { said_at: claim.said_at } : {}),
    ...(bill.minutes ? { minutes: bill.minutes } : {}),
    api_key_id: typeof key === 'string' && key ? key : null,
    // Read on the person's own plan (GET-1085): recorded, so the Activity page is true, but not billed.
    ...(claim?.meta?.own_model ? { own_model: true } : {}),
  };
}

// Where each workspace's sweep stopped (GET-1555): read_ledger_cursor. Starting at the last billable
// read instead meant a workspace whose new claims are not billable (email, notes) never moved its
// start, and every 15 minutes the sweep re-read up to 60 days of its claims: the Micro database's
// CPU ran out and the app went down. The next sweep starts at the cursor less an overlap, for a claim
// whose write committed late. Reading again is harmless: a conversation bills once (its dedup key).
export const CURSOR_OVERLAP_MS = 5 * 60_000;

/** Where a sweep starts: its cursor less the overlap, else the last billable read. Pure. */
export function sweepStart(cursorAt, watermarkAt) {
  const t = Date.parse(String(cursorAt ?? ''));
  return Number.isFinite(t) ? new Date(t - CURSOR_OVERLAP_MS).toISOString() : watermarkAt;
}

/** The workspace's cursor, or null (none yet, or the table not there: then the sweep is as before). */
async function readCursor(supabase, workspaceId) {
  const { data, error } = await supabase.from('read_ledger_cursor').select('swept_to').eq('workspace_id', workspaceId).maybeSingle();
  return error ? null : (data?.swept_to ?? null);
}

/** Move the cursor to when this sweep began. A missing table is not an error. */
async function writeCursor(supabase, workspaceId, at) {
  await supabase.from('read_ledger_cursor').upsert({ workspace_id: workspaceId, swept_to: at, updated_at: new Date().toISOString() }, { onConflict: 'workspace_id' })
    .then(() => null, () => null);
}

async function watermark(supabase, workspaceId) {
  const { data } = await supabase.from('observations').select('observed_at')
    .eq('workspace_id', workspaceId).eq('property', 'noema.read').neq('source', 'gmail')
    .order('observed_at', { ascending: false }).limit(1);
  return data?.[0]?.observed_at ?? new Date(Date.now() - FIRST_LOOKBACK_DAYS * 86400000).toISOString();
}

/**
 * How long a meeting ran, in minutes, from the meeting's own record, or null (GET-516). Fellow
 * stores `duration_minutes` on it; HubSpot an `end_time` beside the start. Narrowed by the
 * (workspace, property) index to the workspace's meetings before the raw filter.
 */
export async function meetingMinutes(supabase, workspaceId, sourceRef) {
  const m = /^source:\/\/([^/]+)\/(.+)$/.exec(String(sourceRef ?? ''));
  if (!m) return null;
  const [, system, id] = m;
  let q = supabase.from('observations').select('observed_at, end_time:raw->>end_time, minutes:raw->>duration_minutes')
    .eq('workspace_id', workspaceId).eq('property', 'interaction.meeting_held').eq('source', system);
  if (system === 'fellow') q = q.eq('raw->>note_id', id);
  else if (system === 'hubspot') q = q.like('external_id', `${id}_%`);
  else if (system === 'recall') q = q.like('external_id', `recall_${id}_%`);
  else return null;
  const { data } = await q.limit(1);
  const row = data?.[0];
  if (!row) return null;
  const mins = Number(row.minutes);
  if (Number.isFinite(mins) && mins > 0) return mins;
  const span = (Date.parse(row.end_time ?? '') - Date.parse(row.observed_at ?? '')) / 60000;
  return Number.isFinite(span) && span > 0 && span < 600 ? span : null;
}

/**
 * Sweep one workspace's claims written since its cursor (or, the first time, its last billable read).
 * `since` reads from there instead and leaves the cursor alone (a backfill or a re-run). Returns how
 * many reads it recorded.
 */
export async function sweepWorkspace(supabase, workspaceId, { since = null, now = Date.now() } = {}) {
  const began = new Date(now).toISOString();
  const cursor = since ? null : await readCursor(supabase, workspaceId);
  const from = since ?? sweepStart(cursor, null) ?? await watermark(supabase, workspaceId);
  const seen = new Set();
  let recorded = 0;
  for (let off = 0; ; off += PAGE) {
    // By WRITE time (computed_at), aliased to the valid_from readValue reads. Since GET-770 a
    // claim's valid_from is when its source was said — a backfill's facts, a thread read a day
    // late, a transcript landing after a newer call all predate the watermark and would never
    // bill. The read happened when we wrote the claim, so it is billed then.
    const { data, error } = await supabase.from('claims')
      .select('entity_id, valid_from:computed_at, said_at:valid_from, ref:value->metadata->>source_ref, meta:value->metadata')
      .eq('workspace_id', workspaceId).gte('computed_at', from)
      .not('value->metadata->>source_ref', 'is', null)
      .order('computed_at').range(off, off + PAGE - 1);
    if (error) throw error;
    for (const c of data ?? []) {
      // The document a sync filed cites its meeting and is not a read (GET-1087). Stamping it billed
      // the sync, and marked the meeting read so that nothing would ever read it.
      if (!c.ref || c.meta?.filed_unread || seen.has(c.ref)) continue;
      seen.add(c.ref);
      let bill = readCredits(c.ref, c.meta ?? {});
      if (!bill) continue;
      // A meeting bills by its real length when its record has one (GET-516).
      if (bill.kind === 'meeting' && !(c.meta?.duration || c.meta?.duration_minutes)) {
        const mins = await meetingMinutes(supabase, workspaceId, c.ref).catch(() => null);
        if (mins) bill = { ...bill, credits: Math.max(1, Math.ceil(mins / 10)), minutes: Math.round(mins) };
      }
      const row = await recordObservation(supabase, {
        workspaceId, entityId: c.entity_id, kind: 'state', property: 'noema.read',
        externalId: `read_${c.ref}`,
        // Any claim citing it says so: a conversation's claims are written by one read.
        value: readValue({ ...c, meta: { ...c.meta, own_model: c.meta?.own_model || (data ?? []).some(o => o.ref === c.ref && o.meta?.own_model) } }, bill),
        source: bill.system, method: 'extraction', observedAt: c.valid_from,
      }).catch(() => null);
      if (row) recorded++;
    }
    if (!data || data.length < PAGE) break;
  }
  // Swept through: the next sweep starts here (less the overlap). A sweep that threw keeps the old cursor.
  if (!since) await writeCursor(supabase, workspaceId, began);
  return recorded;
}

export async function runReadLedger() {
  const supabase = getSupabaseClient();
  const { data: workspaces } = await supabase.from('workspaces').select('id');
  for (const w of workspaces ?? []) {
    try {
      const n = await sweepWorkspace(supabase, w.id);
      if (n) console.log(`[READ_LEDGER] ${w.id} ${n} read(s) recorded`);
    } catch (err) {
      console.error(`[READ_LEDGER] ${w.id} failed:`, err?.message || err);
    }
  }
}

/**
 * Re-price meeting reads recorded at the 30-minute median, now that a meeting's real length can be
 * read from its record (GET-516). Only ever moves a read to its measured length.
 */
export async function repriceMeetings(supabase, workspaceId, { since }) {
  let changed = 0;
  for (let off = 0; ; off += PAGE) {
    const { data, error } = await supabase.from('observations').select('id, value')
      .eq('workspace_id', workspaceId).eq('property', 'noema.read').neq('source', 'gmail')
      .gte('observed_at', since).order('id').range(off, off + PAGE - 1);
    if (error) throw error;
    for (const r of data ?? []) {
      if (r.value?.kind !== 'meeting' || r.value?.minutes) continue;
      const mins = await meetingMinutes(supabase, workspaceId, r.value?.source_ref).catch(() => null);
      if (!mins) continue;
      const credits = Math.max(1, Math.ceil(mins / 10));
      const { error: e } = await supabase.from('observations')
        .update({ value: { ...r.value, credits, minutes: Math.round(mins) } }).eq('id', r.id);
      if (!e) changed++;
    }
    if (!data || data.length < PAGE) break;
  }
  return changed;
}
