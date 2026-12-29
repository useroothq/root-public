// Wispr Flow poller (GET-1136), the only ingest path: Wispr sends no webhooks. Connections are
// personal, so each is scanned for its own finished meetings. The first scan starts when the tool
// was connected; history is the Backfill's.
//
// `since` filters on when a meeting STARTED, and a meeting is only worth reading once Wispr has
// finalized it, which is after the call ends. So a meeting still recording holds the cursor at
// itself, or the scan would move past it and never come back. Others' meetings shared with this
// person are left to the person who recorded them.

import { getSupabaseClient } from '@useroothq/core';
import { reprocessWispr, getWisprConnections } from '../webhooks/handlers/wispr.mjs';
import { wisprClient } from '../lib/wisprClient.mjs';
import { withoutLapsedTrials } from '../lib/trialGate.mjs';

const PAGE_SIZE = 100;
const MAX_PAGES = 10;
const MAX_MEETINGS_PER_RUN = 30;       // the rest next tick; oldest first, so the cursor stays true
const MEETING_SPACING_MS = 2000;
const STOP_HOLDING_MS = 24 * 3600_000; // a meeting unfinished after a day is not going to finish

const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const startOf = (m) => m.start ?? m.modified_at;

/** Of a page of meetings: what to read, oldest first, and the earliest still being recorded. */
export function planScan(meetings, now = Date.now()) {
  const own = meetings.filter(m => m?.id && !m.shared);
  const read = own.filter(m => m.finalized).sort((a, b) => Date.parse(startOf(a)) - Date.parse(startOf(b)));
  const holding = own.filter(m => !m.finalized && now - Date.parse(startOf(m)) < STOP_HOLDING_MS)
    .map(startOf).sort((a, b) => Date.parse(a) - Date.parse(b));
  return { read, holdAt: holding[0] ?? null };
}

/** Where the next scan starts from. Exclusive, so a hold or a failure sits just before its meeting. */
export function nextCursor({ since, newest, holdAt = null, failedAt = null }) {
  const limits = [holdAt, failedAt].filter(Boolean).map(t => Date.parse(t) - 1);
  const to = Math.min(Date.parse(newest), ...limits);
  return to > Date.parse(since) ? new Date(to).toISOString() : since;
}

export async function listSince(client, sinceIso, strict = false) {
  const out = [];
  let cursor;
  for (let page = 0; page < MAX_PAGES; page++) {
    const d = await client.call('search_meetings', { since: sinceIso, limit: PAGE_SIZE, ...(cursor ? { cursor } : {}) });
    if (strict && (!Array.isArray(d?.meetings) || (d.has_more && (!d.next_cursor || page+1 === MAX_PAGES)))) throw Error('Incomplete Wispr page');
    out.push(...(d?.meetings ?? []));
    if (!d?.has_more || !d?.next_cursor) break;
    cursor = d.next_cursor;
  }
  return out;
}

async function pollConnection(supabase, conn) {
  const since = conn.encrypted_credentials?.wispr_cursor || conn.created_at;
  const client = wisprClient(supabase, conn);
  const from = new Date(Date.parse(since) + 1).toISOString();
  const { read, holdAt } = planScan(await listSince(client, from));

  let newest = since, failedAt = null, processed = 0;
  for (const m of read.slice(0, MAX_MEETINGS_PER_RUN)) {
    try {
      await reprocessWispr(supabase, conn.workspace_id, { type: 'poll', data: { id: m.id }, connectionId: conn.id });
      processed++;
      if (startOf(m) > newest) newest = startOf(m);
    } catch (err) {
      console.warn(`[WISPR_POLL] meeting ${m.id} failed:`, err.message);
      if (!failedAt || startOf(m) < failedAt) failedAt = startOf(m);
    }
    await sleep(MEETING_SPACING_MS);
  }

  const cursor = nextCursor({ since, newest, holdAt, failedAt });
  if (cursor !== since) {
    // The token may have rotated during the scan: write onto the row as it is now.
    const { data } = await supabase.from('workflow_provider_connections')
      .select('encrypted_credentials').eq('id', conn.id).maybeSingle();
    await supabase.from('workflow_provider_connections')
      .update({ encrypted_credentials: { ...data?.encrypted_credentials, wispr_cursor: cursor } })
      .eq('id', conn.id);
  }
  if (processed) console.log(`[WISPR_POLL] workspace=${conn.workspace_id}: ${processed} meeting(s) read`);
  return processed;
}

/**
 * The Backfill's read: every finished meeting of every Wispr connection in the workspace inside the
 * window. Already-read meetings are no-ops, so a resumed run pays only for new ones. `guard` runs
 * between meetings so the job can stop (credits, AI provider) part way through.
 */
export async function replayWisprHistory(supabase, workspaceId, { sinceIso, ids = null, guard = async () => {}, onceOnly = true, onProgress = null } = {}) {
  let read = 0, seen = 0;
  const conns = (await getWisprConnections(supabase, workspaceId)).filter(c=>!ids || ids.includes(c.id));
  for (const [part, conn] of conns.entries()) {
    try {
      const { read: meetings } = planScan(await listSince(wisprClient(supabase, conn), sinceIso));
      // How far, of the meetings this connection listed (GET-1196): the sync's percent.
      for (const [i, m] of meetings.entries()) {
        onProgress?.({ done: i, total: meetings.length, part, parts: conns.length });
        try {
          const r = await reprocessWispr(supabase, workspaceId, { type: 'poll', data: { id: m.id }, connectionId: conn.id }, { onceOnly });
          if (!r?.deduped) read++;
        } catch (err) {
          if (err?.name === 'ProviderUnavailable' || err?.name === 'CreditsExhausted') throw err;
          console.warn(`[WISPR_HISTORY] meeting ${m.id} failed:`, err.message);
        }
        if (++seen % 10 === 0) await guard('wispr');
        await sleep(MEETING_SPACING_MS);
      }
    } catch (err) {
      if (err?.name === 'ProviderUnavailable' || err?.name === 'CreditsExhausted') throw err;   // the job pauses
      console.warn(`[WISPR_HISTORY] workspace=${workspaceId}:`, err.message);
    }
  }
  console.log(`[WISPR_HISTORY] workspace=${workspaceId}: ${read} meeting(s) read since ${sinceIso}`);
  return read;
}

export async function pollAllWisprWorkspaces() {
  const supabase = getSupabaseClient();
  const connections = await withoutLapsedTrials(supabase, await getWisprConnections(supabase));
  let total = 0;
  for (const conn of connections) {
    try { total += await pollConnection(supabase, conn); }
    catch (e) { console.error(`[WISPR_POLL] workspace=${conn.workspace_id}:`, e.message); }
  }
  return total;
}
