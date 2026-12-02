// Putting a person into a team (GET-1191). One implementation behind two doors: an invitation
// accepted (routes/api/invitations.mjs) and joining your company's workspace by email domain
// (routes/api/onboarding.mjs). Each door proves the person may join; what joining does lives here.
import { recogniseTeamMembers, adoptCrmOwnership } from '@useroothq/core';
import { invalidateAuthCache } from './auth.mjs';

/** The workspace role a team role gets. */
export const workspaceRoleOf = (teamRole) =>
  ['founder', 'owner', 'admin'].includes(teamRole) ? 'admin' : teamRole === 'member' ? 'member' : 'viewer';

/**
 * Add `user` to `teamId` as `role`: a team member, a member of each of its workspaces, recognised as
 * one of ours there, owner of the CRM records already theirs, and the team they land in. Safe to run
 * twice: a row that is already there is success.
 */
export async function addMemberToTeam(supabase, { user, authUserId, teamId, role = 'member', departmentId = null }) {
  const { error: tmErr } = await supabase.from('team_members').insert({ team_id: teamId, user_id: user.id, role });
  if (tmErr && tmErr.code !== '23505') throw tmErr;

  const { data: allWorkspaces } = await supabase.from('workspaces').select('id').eq('team_id', teamId);
  if (allWorkspaces?.length) {
    const wsRole = workspaceRoleOf(role);
    // A pre-picked department applies only on the workspace it belongs to (departments are per-workspace).
    let deptWorkspaceId = null;
    if (departmentId) {
      const { data: d } = await supabase.from('company_departments').select('workspace_id').eq('id', departmentId).maybeSingle();
      deptWorkspaceId = d?.workspace_id ?? null;
    }
    await Promise.allSettled(allWorkspaces.map(ws => supabase.from('workspace_members').insert({
      workspace_id: ws.id, user_id: user.id, role: wsRole,
      department_id: (deptWorkspaceId && ws.id === deptWorkspaceId) ? departmentId : null,
    }).select().single()));
    // A new teammate is an operator, not a prospect: flag them internal so their mail and our
    // internal meetings are never read as leads. Best-effort.
    await Promise.allSettled(allWorkspaces.map(ws => recogniseTeamMembers(supabase, ws.id)));
    // Imported CRM rows carry the owner's email and no user id until that person exists (GET-284).
    await Promise.allSettled(allWorkspaces.map(ws => adoptCrmOwnership(supabase, ws.id, user.id)));
  }

  if (user.team_id !== teamId) {
    try { await supabase.from('users').update({ team_id: teamId }).eq('id', user.id); } catch { /* best-effort */ }
    // Their team just changed; the identity cache must not serve the old one (GET-312).
    invalidateAuthCache(authUserId);
  }
  if (!user.onboarding_completed_at) {
    try { await supabase.from('users').update({ onboarding_completed_at: new Date().toISOString() }).eq('id', user.id); } catch { /* best-effort */ }
  }
}
