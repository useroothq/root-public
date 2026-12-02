// Routing's re-read sweep (GET-1157). A call is queued for a re-read (call_relationships
// .reread_requested_at) when someone sets a person's relationship, so what was filed from it follows
// the new group, or when they retry a read that failed. Every 15 minutes this takes the queue,
// oldest first, and runs each call through the ingest it came from:
//
//   meetings (Fireflies, Granola, Wispr Flow, Fellow, RingCentral)  the note-taker's reprocessor,
//       the same door /internal/reingest uses. The relationship read takes the set relationship
//       (or reads a failed call again), and the extraction reads it, past the same-text skip
//       while the request is open (signals/index.mjs alreadyReadSameText).
//   email (Gmail)  the thread reader, for threads with a message in the last 120 days.
//
// Anything else (Fathom, Slack, a bot recording, an email older than that) has no way to be read
// again from here: its request is cleared, and the relationship applies from its next read.
//
// After a re-read, what the call filed before that its people's groups (as the re-read left them)
// would not file is retired: invalid_at, never deleted (core retireOffGroupClaims). Re-read first,
// retire second, so a read that fails takes nothing away; a read that fails again (read_failed)
// retires nothing. Setting a relationship already retired by the setting (the API does it for every
// source); this catches what the re-read itself moved, e.g. a failed read filed as a prospect that
// now reads as a friend.
//
// A request is cleared only if it is still the one that was taken, so a newer one is never lost.
// A re-read that throws stays queued for the next sweep, for a day at most. Held by the workspace's
// credit gate: a workspace that may not read keeps its queue until it can.

import { getSupabaseClient, loadExtractionGroups, mergeGroups, retireOffGroupClaims, isNotRead } from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';
import { REINGEST } from '../webhooks/reingest.mjs';
import { rereadThreadsByRef } from './emailThreadsDaily.mjs';

const DAY = 86400000;

/** "source://granola/abc" -> { tool: 'granola', id: 'abc' }, else null. Pure. */
export function parseSourceRef(ref) {
  const m = /^source:\/\/([a-z0-9_-]+)\/(.+)$/i.exec(String(ref ?? ''));
  return m ? { tool: m[1].toLowerCase(), id: m[2] } : null;
}

// Which sources can be read again: core canRereadCall, which the API checks before queueing. It
// must name the REINGEST keys plus gmail.

export async function runRoutingRereads({ supabase = getSupabaseClient(), limit = 25, now = Date.now(), deps = {} } = {}) {
  const gate = deps.mayRead ?? mayReadWorkspace;
  const reingest = deps.reingest ?? REINGEST;
  const rereadEmail = deps.rereadThreadsByRef ?? rereadThreadsByRef;
  const retire = deps.retire ?? retireOffGroupClaims;
  const groupsFor = deps.loadGroups ?? ((ws) => loadExtractionGroups(supabase, ws).catch(() => mergeGroups([])));
  const { data, error } = await supabase.from('call_relationships')
    .select('workspace_id, source_ref, reread_requested_at')
    .not('reread_requested_at', 'is', null)
    .order('reread_requested_at', { ascending: true }).limit(limit);
  if (error) {
    // No column yet (migration not applied): nothing is queued.
    if (['42P01', 'PGRST205', '42703', 'PGRST204'].includes(error.code)) return { taken: 0, read: 0, cleared: 0, failed: 0 };
    throw error;
  }
  const stats = { taken: (data ?? []).length, read: 0, cleared: 0, failed: 0, held: 0, retired: 0 };
  const clear = async (row) => {
    await supabase.from('call_relationships').update({ reread_requested_at: null })
      .eq('workspace_id', row.workspace_id).eq('source_ref', row.source_ref).eq('reread_requested_at', row.reread_requested_at);
    stats.cleared++;
  };
  const retireAfter = async (row) => {
    try {
      const { data: v } = await supabase.from('call_relationships').select('*')
        .eq('workspace_id', row.workspace_id).eq('source_ref', row.source_ref).maybeSingle();
      if (!v || isNotRead(v)) return;
      const r = await retire(supabase, row.workspace_id, row.source_ref, { contactIds: v.contact_ids ?? [], people: v.people ?? [], groups: await groupsFor(row.workspace_id) });
      stats.retired += (r?.claims ?? 0) + (r?.about_us ?? 0);
    } catch (err) {
      console.warn(`[ROUTING_REREAD] ${row.source_ref}: could not retire facts:`, err?.message || err);
    }
  };
  const allowed = new Map();
  const mayRead = async (ws) => {
    if (!allowed.has(ws)) allowed.set(ws, await Promise.resolve(gate(ws)).then(g => g?.allowed !== false, () => true));
    return allowed.get(ws);
  };

  const email = new Map();   // workspace -> rows
  for (const row of data ?? []) {
    if (!await mayRead(row.workspace_id)) { stats.held++; continue; }
    const src = parseSourceRef(row.source_ref);
    if (src?.tool === 'gmail') { email.set(row.workspace_id, [...(email.get(row.workspace_id) ?? []), row]); continue; }
    const build = src ? reingest[src.tool] : null;
    if (!build) { await clear(row); continue; }
    try {
      const [run, body] = build(src.id, null);
      await run(supabase, row.workspace_id, body);
      stats.read++;
      await retireAfter(row);
      await clear(row);
    } catch (err) {
      stats.failed++;
      console.warn(`[ROUTING_REREAD] ${row.source_ref} failed:`, err?.message || err);
      if (now - Date.parse(row.reread_requested_at) > DAY) await clear(row);
    }
  }
  for (const [ws, rows] of email) {
    try {
      const { read } = await rereadEmail(supabase, ws, rows.map(r => r.source_ref));
      stats.read += read.length;
      for (const r of rows) if (read.includes(r.source_ref)) await retireAfter(r);
      for (const r of rows) await clear(r);   // not found in the window: applies from its next read
    } catch (err) {
      stats.failed += rows.length;
      console.warn(`[ROUTING_REREAD] email for ${ws} failed:`, err?.message || err);
      for (const r of rows) if (now - Date.parse(r.reread_requested_at) > DAY) await clear(r);
    }
  }
  if (stats.taken) console.log(`[ROUTING_REREAD] taken ${stats.taken} · read ${stats.read} · cleared ${stats.cleared} · failed ${stats.failed} · held ${stats.held} · retired ${stats.retired}`);
  return stats;
}
