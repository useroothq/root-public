// Who may delete an account or a person (GET-1233). DELETE /api/companies/:id answered any signed-in
// member who knew an id: a teammate's account, or one they had nothing to do with. Now:
//
// - Only a member of the record's workspace (a non-member is refused before anything is read).
// - A teammate's personal record is not found, as everywhere else (GET-1143).
// - An owner or admin of the workspace may delete anything they can see.
// - Anyone else only what is theirs: they are among its relationship owners (for an account, its
//   own or its people's, the same people its delete takes with it). A record nobody owns is the
//   whole company's, so only an owner or admin deletes it.
import { isWorkspaceMember, isWorkspaceAdmin } from './authz.mjs';
import { requestHidden } from './visibility.mjs';
import { ownersOf, peopleAt } from './shareRecords.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * -> { member: false } when the caller has no seat here, else
 *    { member: true, results: [{ id, ok: true } | { id, error: 'invalid_id' | 'not_found' | 'not_yours' }] }
 * `kind` is 'account' | 'person'. `hiddenOf` is for tests.
 */
export async function deleteGate(supabase, req, workspaceId, ids, { kind, userId, hiddenOf = requestHidden } = {}) {
  if (!(await isWorkspaceMember(supabase, workspaceId, userId))) return { member: false };
  const admin = await isWorkspaceAdmin(supabase, workspaceId, userId);
  const hidden = await hiddenOf(supabase, workspaceId, req);
  // Only this workspace's records of this kind: an id from elsewhere is not found.
  const valid = ids.filter((id) => UUID.test(String(id)));
  const here = new Set();
  for (let i = 0; i < valid.length; i += 200) {
    const { data, error } = await supabase.from('entities').select('id, type')
      .eq('workspace_id', workspaceId).in('id', valid.slice(i, i + 200));
    if (error) throw error;
    for (const e of data ?? []) if (e.type === (kind === 'account' ? 'company' : 'person')) here.add(e.id);
  }
  const results = [];
  for (const id of ids) {
    if (!UUID.test(String(id))) { results.push({ id, error: 'invalid_id' }); continue; }
    if (!here.has(id) || hidden.has(id)) { results.push({ id, error: 'not_found' }); continue; }
    if (!admin) {
      const people = kind === 'account' ? await peopleAt(supabase, workspaceId, id) : [];
      const owners = await ownersOf(supabase, workspaceId, id, people);
      if (!owners.has(userId)) { results.push({ id, error: 'not_yours' }); continue; }
    }
    results.push({ id, ok: true });
  }
  return { member: true, results };
}

/** The HTTP status for one refused id. */
export const deleteStatus = (error) => (error === 'not_yours' ? 403 : error === 'invalid_id' ? 400 : 404);
