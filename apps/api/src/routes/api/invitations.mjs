import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { ensureUserAndTeam } from '../../lib/auth.mjs';
import { addMemberToTeam } from '../../lib/joinTeam.mjs';
import { canJoinByInvitedEmail, authProviderName, emailConfirmedWithoutRoundTrip } from '../../lib/authProvider/index.mjs';

export const invitationsRouter = Router();

// GET /api/invitations/:token — public, no auth
invitationsRouter.get('/:token', async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { token } = req.params;
    if (!token || token.length > 100) return res.status(400).json({ error: 'invalid_token_format' });

    const { data: invitation, error } = await supabase
      .from('team_invitations')
      .select('*, teams:team_id(id, name), invited_by:invited_by_user_id(id, name, email)')
      .eq('token', token)
      .maybeSingle();
    if (error) throw error;
    if (!invitation) return res.status(404).json({ error: 'invitation_not_found' });
    if (new Date(invitation.expires_at) < new Date()) return res.status(400).json({ error: 'invitation_expired' });
    if (invitation.status !== 'pending') return res.status(400).json({ error: 'invitation_already_processed', status: invitation.status });

    return res.json({ invitation: { id: invitation.id, email: invitation.email, role: invitation.role, team: invitation.teams, invited_by: invitation.invited_by, expires_at: invitation.expires_at } });
  } catch (err) {
    return res.status(500).json({ error: 'internal_error', ...(process.env.NODE_ENV !== 'production' && { detail: String(err.message) }) });
  }
});

// POST /api/invitations/:token/accept — requires auth
invitationsRouter.post('/:token/accept', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { token } = req.params;

    const { data: invitation, error: inviteError } = await supabase
      .from('team_invitations')
      .select('*, teams:team_id(id, name)')
      .eq('token', token)
      .maybeSingle();
    if (inviteError) throw inviteError;
    if (!invitation) return res.status(404).json({ error: 'invitation_not_found' });
    if (new Date(invitation.expires_at) < new Date()) {
      await supabase.from('team_invitations').update({ status: 'expired', updated_at: new Date().toISOString() }).eq('id', invitation.id);
      return res.status(400).json({ error: 'invitation_expired' });
    }

    let { user } = await ensureUserAndTeam(req.user, true);
    // Supabase Auth (self-host): a new invitee may have no Root user yet. Under
    // autoconfirm an invite is never joined by matching the email, because anyone can
    // sign up as any address; and with DISABLE_SIGNUPS, /me never makes them a user of
    // their own. The token is the proof: provision them straight into the invited team,
    // provided the invite is still pending and addressed to this sign-in's email.
    // Never reached on Clerk, where /me provisions the invitee by email as before.
    if (!user && authProviderName() === 'supabase') {
      if ((req.user?.email || '').toLowerCase() !== invitation.email.toLowerCase()) return res.status(403).json({ error: 'email_mismatch' });
      if (invitation.status !== 'pending') return res.status(400).json({ error: 'invitation_already_processed', status: invitation.status });
      // Same proof as below, checked BEFORE provisioning, so a refused invitee is never left
      // with a users row already pointing at the invited team.
      if (!emailConfirmedWithoutRoundTrip() && !(await canJoinByInvitedEmail(req.user?.id, req.user?.email))) {
        return res.status(403).json({ error: 'email_unverified' });
      }
      ({ user } = await ensureUserAndTeam(req.user, false, { invitation }));
    }
    // A just-signed-up / just-returned-from-Google user may not be provisioned in
    // our DB yet (that happens lazily on /api/users/me). Return a retryable 409
    // instead of throwing a scary 500 — the client retries once the row exists.
    if (!user) return res.status(409).json({ error: 'provisioning', retry: true });
    if (user.email.toLowerCase() !== invitation.email.toLowerCase()) return res.status(403).json({ error: 'email_mismatch' });
    // The invite is addressed to an email; only someone who has proved they own it may take
    // it. Always true on Clerk (Cloud unchanged); on Supabase Auth it requires the address to
    // be proven by a confirmation email (see emailProvenByRoundTrip). Under autoconfirm no
    // address ever is, so there the invite link's token (sent to that address) is the only
    // proof there can be, and the email-equality check above is what remains.
    if (!emailConfirmedWithoutRoundTrip() && !(await canJoinByInvitedEmail(req.user?.id, user.email))) {
      return res.status(403).json({ error: 'email_unverified' });
    }

    const memberRole = invitation.role || 'member';

    // Idempotent accept. The frictionless flow can fire accept more than once (an
    // auto-accept effect + a returning-from-OAuth render + a manual click can all
    // race), so "already a member" or "already accepted by THIS user" must succeed,
    // not 500/400 — otherwise the winner joins the user but the loser shows an error
    // screen. Only a link already used by SOMEONE ELSE is a real failure.
    const { data: existingMember } = await supabase.from('team_members').select('id, role').eq('team_id', invitation.team_id).eq('user_id', user.id).maybeSingle();
    if (existingMember) {
      await supabase.from('team_invitations').update({ status: 'accepted', accepted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', invitation.id);
      return res.json({ success: true, team: invitation.teams, role: existingMember.role || memberRole, onboarding_completed: true });
    }
    if (invitation.status !== 'pending') return res.status(400).json({ error: 'invitation_already_processed', status: invitation.status });

    // Joining itself is shared with joining by email domain (GET-1191).
    await addMemberToTeam(supabase, { user, authUserId: req.user?.id, teamId: invitation.team_id, role: memberRole, departmentId: invitation.department_id || null });

    await supabase.from('team_invitations').update({ status: 'accepted', accepted_at: new Date().toISOString(), updated_at: new Date().toISOString() }).eq('id', invitation.id);

    return res.json({ success: true, team: invitation.teams, role: memberRole, onboarding_completed: true });
  } catch (err) {
    // Past the free seats on a self-hosted server (team licence): say so, not a 500.
    return res.status(500).json({ error: 'internal_error', ...(process.env.NODE_ENV !== 'production' && { detail: String(err.message) }) });
  }
});
