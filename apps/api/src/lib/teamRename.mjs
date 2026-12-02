// Renaming the workspace (GET-1235). Settings › General's "Workspace name" is the name of the team
// that owns the workspace (teams.name), which the rail, the switcher and the browser tab show.
//
// Who may rename it:
//   - anyone whose home team it is, or a founder/owner/admin on its member list (as before), and
//   - an owner or admin of any workspace that team owns, read from workspace_members. Operators
//     and invited admins are often not on team_members at all, and were refused (the bug).
import { getSupabaseClient } from '@useroothq/core';
import { checkTeamMembership } from './teamMembership.mjs';

export const MAX_TEAM_NAME = 120;
const WORKSPACE_ADMIN_ROLES = ['founder', 'owner', 'admin'];

/** True when `userId` is an owner/admin of a workspace that `teamId` owns. */
export async function isWorkspaceAdminOfTeam(supabase, userId, teamId) {
  const { data: rows } = await supabase.from('workspace_members')
    .select('workspace_id, role').eq('user_id', userId).in('role', WORKSPACE_ADMIN_ROLES);
  const ids = (rows ?? []).map((r) => r.workspace_id);
  if (!ids.length) return false;
  const { data: ws } = await supabase.from('workspaces').select('id').in('id', ids).eq('team_id', teamId);
  return (ws ?? []).length > 0;
}

/** May this caller rename the team? */
export async function canRenameTeam(supabase, { userId, homeTeamId, teamId }) {
  if (!userId || !teamId) return false;
  if (homeTeamId && homeTeamId === teamId) return true;
  if (await checkTeamMembership(userId, teamId, ['founder', 'owner', 'admin'])) return true;
  return isWorkspaceAdminOfTeam(supabase, userId, teamId);
}

/**
 * PATCH /api/teams/:teamId { name }.
 * resolveCaller(req) → { userId, homeTeamId }; onRenamed(req, team) runs after a save (the route
 * drops the caller's cached identity there, so the /me the app reloads carries the new name).
 */
export function renameTeamHandler({ resolveCaller, onRenamed }) {
  return async (req, res) => {
    try {
      const supabase = getSupabaseClient();
      const { teamId } = req.params;
      const name = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
      if (!name) return res.status(400).json({ error: 'name_required', message: 'Give the workspace a name.' });
      if (name.length > MAX_TEAM_NAME) {
        return res.status(400).json({ error: 'name_too_long', message: `Keep the name under ${MAX_TEAM_NAME} characters.` });
      }
      const caller = await resolveCaller(req);
      if (!(await canRenameTeam(supabase, { ...caller, teamId }))) {
        return res.status(403).json({ error: 'not_workspace_admin', message: 'Only an owner or admin of this workspace can rename it.' });
      }
      const { data: team, error } = await supabase.from('teams').update({ name }).eq('id', teamId).select('id, name').maybeSingle();
      if (error) throw error;
      if (!team) return res.status(404).json({ error: 'team_not_found', message: 'This workspace no longer exists.' });
      try { onRenamed?.(req, team); } catch { /* best effort */ }
      return res.json({ team });
    } catch (err) {
      return res.status(500).json({ error: 'internal_error', message: 'Could not save the name. Try again.', ...(process.env.NODE_ENV !== 'production' && { detail: String(err.message) }) });
    }
  };
}
