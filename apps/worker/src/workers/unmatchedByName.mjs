// Unmatched calls that name someone we already have (GET-1166). A note-taker call with no addresses
// is parked in unresolved_ingest with the names it carried ("Tove Sand", from the title or a
// speaker). The ingest's own speaker-name match refuses to guess when two records share the name,
// which is right at that moment, but the duplicate is often merged an hour later and the call stays
// parked for good. This sweep takes the queue again: a detected full name (first and last) that is
// exactly one existing contact in the workspace, case and spacing aside, links the call to them
// through the normal re-ingest (the same door Routing's "Who's this with?" uses). No match, or more
// than one, leaves it where it is. The recorder's own name never matches: that is us.

import { getSupabaseClient, normalizePersonName, loadMemberIdentities, ownSideMatch } from '@useroothq/core';
import { mayReadWorkspace } from '../lib/creditGate.mjs';
import { REINGEST } from '../webhooks/reingest.mjs';
import { likeEscape } from '../utils/calendarEvent.mjs';

/** A detected name we may match on: first and last both there (pure). */
export function fullNameOf(name) {
  const n = normalizePersonName(name);
  return n.split(' ').filter(Boolean).length >= 2 ? n : null;
}

/**
 * The one contact these detected names are (pure), or null. `contacts`: [{ id, first_name, last_name }].
 * Every full name is looked up; a name with two records, or two names that are two people, is no match.
 */
export function uniqueNameMatch(detectedNames = [], contacts = []) {
  const ids = new Set();
  for (const raw of detectedNames) {
    const name = fullNameOf(raw);
    if (!name) continue;
    const hits = [...new Set(contacts.filter(c => normalizePersonName(`${c.first_name ?? ''} ${c.last_name ?? ''}`) === name).map(c => c.id))];
    if (hits.length > 1) return null;
    if (hits.length === 1) ids.add(hits[0]);
  }
  return ids.size === 1 ? [...ids][0] : null;
}

async function candidatesFor(supabase, workspaceId, names) {
  const out = new Map();
  for (const raw of names) {
    const name = fullNameOf(raw);
    if (!name) continue;
    const last = name.split(' ').pop();
    const { data } = await supabase.from('contacts').select('id, first_name, last_name, email')
      .eq('workspace_id', workspaceId).ilike('last_name', `%${likeEscape(last)}%`).limit(25);
    for (const c of data ?? []) out.set(c.id, c);
  }
  return [...out.values()];
}

/**
 * Link the parked calls whose name is one contact. `apply: false` only reports. Returns
 * [{ id, source, external_id, entity_id, linked }].
 */
export async function matchUnresolvedByName({ supabase = getSupabaseClient(), workspaceId = null, limit = 50, apply = true, deps = {} } = {}) {
  const reingest = deps.reingest ?? REINGEST;
  const gate = deps.mayRead ?? mayReadWorkspace;
  const members = deps.loadMembers ?? loadMemberIdentities;
  let q = supabase.from('unresolved_ingest').select('id, workspace_id, source, external_id, detected_names, detected_emails, status')
    .eq('status', 'pending');
  if (workspaceId) q = q.eq('workspace_id', workspaceId);
  const { data, error } = await q.limit(limit);
  if (error) { if (['42P01', 'PGRST205'].includes(error.code)) return []; throw error; }
  const team = new Map();
  const out = [];
  for (const row of data ?? []) {
    if ((row.detected_emails ?? []).length || !(row.detected_names ?? []).length) continue;
    const build = reingest[row.source];
    if (!build) continue;
    if (!team.has(row.workspace_id)) team.set(row.workspace_id, await Promise.resolve().then(() => members(supabase, row.workspace_id)).catch(() => []));
    const ours = team.get(row.workspace_id);
    const contacts = (await candidatesFor(supabase, row.workspace_id, row.detected_names))
      .filter(c => { const m = ownSideMatch({ name: `${c.first_name ?? ''} ${c.last_name ?? ''}`, email: c.email }, ours); return !m || m.how === 'fuzzy'; });
    const entityId = uniqueNameMatch(row.detected_names, contacts);
    if (!entityId) continue;
    const hit = { id: row.id, source: row.source, external_id: row.external_id, entity_id: entityId, linked: false };
    out.push(hit);
    if (!apply) continue;
    if (!await Promise.resolve(gate(row.workspace_id)).then(g => g?.allowed !== false, () => true)) continue;
    try {
      const [run, body] = build(row.external_id, entityId);
      const r = await run(supabase, row.workspace_id, body);
      hit.linked = true;
      // The ingest closes the row when it logs; a call already on the timeline logs nothing new.
      await supabase.from('unresolved_ingest').update({ status: 'resolved', resolved_entity_id: entityId, resolved_at: new Date().toISOString() })
        .eq('id', row.id).eq('status', 'pending');
      console.log(`[UNMATCHED_BY_NAME] ${row.source} ${row.external_id} -> ${entityId} (${r?.logged ?? 0} logged)`);
    } catch (err) {
      console.warn(`[UNMATCHED_BY_NAME] ${row.source} ${row.external_id} failed:`, err?.message || err);
    }
  }
  return out;
}
