// Setting a person's relationship, and claiming a record as one of ours (GET-1157, GET-1159).
// The Logs drawer's Routing tab did this inline; it lives here so every caller runs the exact same steps.

import { callGroupOf, loadSetRelationships, canRereadCall, retireOffGroupClaims } from './relationshipGroups.mjs';
import { markEntityInternal, recordMemberAddress, hideTeammateAlias } from '../db/teamMembers.js';

const MISSING = new Set(['42P01', 'PGRST205', '42703']);
const UNKNOWN_COLUMN = new Set(['PGRST204', '42703']);

/**
 * One person's relationship, as the owner's word: kept as set, and every call they are on follows
 * it, is queued to be read again where it can be, and loses the facts its new groups don't allow.
 * Returns { calls, queued, retired }.
 */
export async function applyPersonRelationship(supabase, workspaceId, { userId = null, contactId, group, groups, note = null, retire = retireOffGroupClaims }) {
  const now = new Date().toISOString();
  const row = { workspace_id: workspaceId, contact_id: contactId, group_key: group, set_by: userId ?? null, set_at: now, note,
    status: 'set', confidence: 1, ask_priority: 0 };
  let { error: setError } = await supabase.from('contact_relationships').upsert(row, { onConflict: 'workspace_id,contact_id' });
  if (setError && UNKNOWN_COLUMN.has(setError.code)) {
    const { status: _s, confidence: _c, ask_priority: _a, ...older } = row;
    ({ error: setError } = await supabase.from('contact_relationships').upsert(older, { onConflict: 'workspace_id,contact_id' }));
  }
  if (setError) throw setError;
  const { data: rows, error } = await supabase.from('call_relationships').select('*')
    .eq('workspace_id', workspaceId).overlaps('contact_ids', [contactId]);
  if (error && !MISSING.has(error.code)) throw error;
  const set = await loadSetRelationships(supabase, workspaceId, (rows ?? []).flatMap(r => r.contact_ids ?? []));
  set.set(contactId, { group, set_at: now, status: 'set' });
  let queued = 0;
  const retired = { claims: 0, about_us: 0 };
  for (const r of rows ?? []) {
    const ids = r.contact_ids ?? [];
    const people = ids.map((id, i) => (id && set.get(String(id))?.group) || r.people?.[i] || r.group_key);
    // Everyone on it set: the call is decided. Otherwise the others keep the read's place.
    const allSet = ids.length > 0 && ids.every(id => id && set.get(String(id))?.status !== 'proposed' && set.has(String(id)));
    const reread = canRereadCall(r.source_ref);
    queued += reread ? 1 : 0;
    const { error: e } = await supabase.from('call_relationships').update({
      people, group_key: callGroupOf(people, groups), decided_by: 'person', updated_at: now,
      ...(allSet ? { unsure: false, confidence: 1, read_failed: false } : {}),
      ...(reread ? { reread_requested_at: now } : {}),
    }).eq('workspace_id', workspaceId).eq('source_ref', r.source_ref);
    if (e) throw e;
    // A failure to retire is logged, never a failed save: the setting is what was asked for.
    try {
      const r2 = await retire(supabase, workspaceId, r.source_ref, { contactIds: ids, people, groups });
      retired.claims += r2?.claims ?? 0; retired.about_us += r2?.about_us ?? 0;
    } catch (err) {
      console.warn('[relationship] could not retire facts for', r.source_ref, err?.message || err);
    }
  }
  return { calls: (rows ?? []).length, queued, retired };
}

/**
 * "Me" (GET-1159): this record is a member under another address. The address joins theirs
 * (member_addresses, which every "is this one of ours" check reads), the record becomes theirs
 * (internal, with their member id), and every call it is on follows as a teammate's.
 * `email`: the record's address, or null. Returns applyPersonRelationship's counts.
 */
export async function confirmOwnRecord(supabase, workspaceId, { userId, setBy = userId, contactId, email = null, groups, note = null, retire, markInternal = markEntityInternal, source = 'manual', hide = false, hideAlias = hideTeammateAlias }) {
  const address = email ? String(email).trim().toLowerCase() : null;
  if (address) await recordMemberAddress(supabase, workspaceId, { userId, email: address, contactId, setBy: setBy ?? null, source });
  await markInternal(supabase, workspaceId, contactId, userId);
  const out = await applyPersonRelationship(supabase, workspaceId, { userId: setBy, contactId, group: 'teammate', groups, note, ...(retire ? { retire } : {}) });
  // "This is me" / "This is a teammate" on a contact (GET-1228): the record is their other address,
  // so it leaves People, the graph, search and every count (core hideTeammateAlias).
  if (hide) await hideAlias(supabase, workspaceId, contactId, userId);
  return out;
}
