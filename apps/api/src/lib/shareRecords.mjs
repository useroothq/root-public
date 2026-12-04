// Share with company, and undo it (GET-1139, GET-1143). A personal account or person becomes the
// company's with an is_shared claim; Company Brain lists it and every teammate reads it. Undo makes it
// personal again.
//
// - Only what the sharer can see can be shared: a teammate's personal record answers not_found, so a
//   share never reveals one.
// - Sharing an account shares its people the sharer can see, marked shared_via that account. Undo on
//   the account takes back exactly those, and leaves a person shared on their own.
// - Undo is for whoever the record is personal to, or an owner or admin: anyone else would only be
//   taking it away from its owners.
// - A teammate or our own company is never the company's customer, so neither is shared.

import { assertClaims, getInternalEntityIds, forgetPrivateIds, markEntityShared } from '@useroothq/core';
import { requestOpener, requestViewer } from './visibility.mjs';

const SHARED_VIA = 'shared_via';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Who a record is personal to: its relationship_owner seats, and for an account its people's. */
export async function ownersOf(supabase, workspaceId, entityId, peopleIds = []) {
  const ids = [entityId, ...peopleIds];
  const owners = new Set();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('claims').select('value')
      .eq('workspace_id', workspaceId).eq('property', 'relationship_owner').is('invalid_at', null)
      .in('entity_id', ids.slice(i, i + 200));
    if (error) throw error;
    for (const r of data ?? []) {
      const v = r.value ?? {};
      for (const u of [v.primary, v.assigned, ...(Array.isArray(v.members) ? v.members.map(m => m?.user_id) : [])]) if (u) owners.add(u);
    }
  }
  return owners;
}

export async function peopleAt(supabase, workspaceId, accountId) {
  const { data, error } = await supabase.from('relationships').select('from_entity_id')
    .eq('workspace_id', workspaceId).eq('type', 'works_at').eq('to_entity_id', accountId).is('valid_to', null)
    .limit(5000);
  if (error) throw error;
  return [...new Set((data ?? []).map(r => r.from_entity_id))];
}

async function sharedViaOf(supabase, workspaceId, ids) {
  const out = new Map();
  for (let i = 0; i < ids.length; i += 200) {
    const { data, error } = await supabase.from('claims').select('entity_id, property, value')
      .eq('workspace_id', workspaceId).in('property', [SHARED_VIA, 'is_shared']).is('invalid_at', null)
      .in('entity_id', ids.slice(i, i + 200));
    if (error) throw error;
    for (const r of data ?? []) {
      const cur = out.get(r.entity_id) ?? {};
      if (r.property === SHARED_VIA) cur.via = typeof r.value === 'string' ? r.value : null;
      if (r.property === 'is_shared') cur.shared = r.value === true;
      out.set(r.entity_id, cur);
    }
  }
  return out;
}

/**
 * Share (on = true) or undo (on = false) each of `ids`, all of one `kind` ('account' | 'person').
 * -> [{ id, ok, is_shared, people? } | { id, error }], one per id, in order.
 */
export async function shareRecords(supabase, req, workspaceId, { ids, on, kind }) {
  // What this caller may not open: a teammate's personal record and, on a closed workspace, anything
  // outside their book (GET-1757). A share must not say it exists.
  const opens = await requestOpener(supabase, workspaceId, req);
  const hidden = { has: (id) => !opens(id, kind === 'account' ? 'company' : 'person') };
  const hiddenPerson = (id) => !opens(id, 'person');
  const internal = await getInternalEntityIds(supabase, workspaceId).catch(() => new Set());
  const viewer = requestViewer(req);
  const admin = req.viewerScope === 'admin';
  const out = [];
  for (const id of ids) {
    if (!UUID.test(String(id))) { out.push({ id, error: 'invalid_id' }); continue; }
    // A teammate's personal record is not found, whoever asks: a share must not say it exists.
    if (hidden.has(id)) { out.push({ id, error: 'not_found' }); continue; }
    if (on && internal.has(id)) { out.push({ id, error: kind === 'account' ? 'own_company' : 'team_member' }); continue; }
    const people = kind === 'account' ? await peopleAt(supabase, workspaceId, id) : [];
    if (!on && !admin) {
      const owners = await ownersOf(supabase, workspaceId, id, people);
      if (owners.size && !owners.has(viewer)) { out.push({ id, error: 'not_yours' }); continue; }
    }
    await markEntityShared(supabase, workspaceId, id, on);
    if (kind === 'person') await assertClaims(supabase, workspaceId, id, { values: { [SHARED_VIA]: null }, source: 'user' });
    let moved = 0;
    if (kind === 'account' && people.length) {
      const state = await sharedViaOf(supabase, workspaceId, people);
      for (const p of people) {
        const s = state.get(p) ?? {};
        if (on) {
          // Their people the sharer can see, not a teammate, and not already shared on their own.
          if (hiddenPerson(p) || internal.has(p) || s.shared) continue;
          await assertClaims(supabase, workspaceId, p, { values: { is_shared: true, [SHARED_VIA]: id }, source: 'user' });
          moved++;
        } else if (s.via === id) {
          await assertClaims(supabase, workspaceId, p, { values: { is_shared: null, [SHARED_VIA]: null }, source: 'user' });
          moved++;
        }
      }
    }
    out.push({ id, ok: true, is_shared: on, ...(kind === 'account' ? { people: moved } : {}) });
  }
  forgetPrivateIds(workspaceId);
  return out;
}

/** Body → the ids to act on: `ids` for a bulk call, else the one in the path. At most 500. */
export function shareIds(body, pathId) {
  const list = Array.isArray(body?.ids) ? body.ids : pathId ? [pathId] : [];
  return [...new Set(list.map(String))].slice(0, 500);
}
