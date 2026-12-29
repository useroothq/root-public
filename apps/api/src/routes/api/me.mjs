import { roleTags } from '../../lib/roleProfiles.mjs';
import { Router } from 'express';
import { getSupabaseClient, forgetMessageViewers } from '@useroothq/core';
import { mailAccounts } from './onboarding.mjs';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { ensureUserAndTeam } from '../../lib/auth.mjs';
import { getCountryFromRequest } from '../../lib/geo.mjs';
import { isAdminEmail } from '../../utils/adminAccess.js';
import { isSelfHosted } from '../../lib/plans.mjs';
import { integrationStatus } from '../../lib/instanceSetup.mjs';
import { buildMemoryOverview } from '../../lib/memoryExtract.mjs';
import { PERSONAL_ADDRESSES, personalAddressesOf } from '../../lib/personalAddresses.mjs';

export const meRouter = Router();

const userActiveWorkspace = new Map();

// ─── Agent personalization, per member ──────────────────────────────────────
//
// The agent works off the same verified record for everyone, but the job on top
// of it differs: a founder wants the deal, an SDR wants the opener, RevOps wants
// the pattern. So each member tells their agent who they are and what they care
// about, and that rides along in the system prompt for their chats only.
//
// Scoped to (workspace, member) — the same person can be a founder in their own
// workspace and a consultant in a client's.

// The jobs we offer in the dropdown. Kept in lockstep with JOB_ROLES in the
// frontend Settings page; the agent turns the value into a sentence.
export const JOB_ROLES = [
  'founder', 'sales', 'sdr', 'account_executive', 'revops',
  'marketing', 'customer_success', 'agency', 'engineer', 'other',
];

// The role values, in the words a person would use. Mirrors JOB_ROLE_OPTIONS in the
// frontend Settings page.
const JOB_ROLE_LABEL = {
  founder: 'Founder', sales: 'Sales', account_executive: 'Account executive', sdr: 'SDR',
  revops: 'RevOps', marketing: 'Marketing', customer_success: 'Customer success',
  agency: 'Agency / consultant', engineer: 'Engineer', other: 'Other',
};

// Structured prefs. `format` and `length` are legacy: they belonged to the Behaviour surface
// and nothing reads them any more — answer shape is learned now. They stay in the whitelist so
// an old stored value round-trips instead of being silently dropped from someone's row.
// `memory_enabled` is the one that matters: a consent switch, not a behaviour instruction.
const PREF_VALUES = {
  format: ['bullets', 'prose'],
  length: ['brief', 'standard', 'thorough'],
};
// Keep only known pref keys with allowed values.
function sanitizePrefs(input) {
  if (input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) return undefined; // invalid
  const out = {};
  for (const [k, allowed] of Object.entries(PREF_VALUES)) {
    if (input[k] != null && allowed.includes(input[k])) out[k] = input[k];
  }
  return Object.keys(out).length ? out : null;
}

// GET /api/me/agent-profile?workspaceId=…
// GET /api/me/roles — the role catalogue, served rather than duplicated.
//
// The Reporting page used to carry its own hand-kept copy of the role tags, with a "keep the
// two in sync" comment on it. The frontend has no build dependency on the API, so the honest
// way to share one table is to serve it — the same shape the provider catalogue already uses.
// No auth beyond a session: this is static product vocabulary, not workspace data.
meRouter.get('/roles', verifySupabaseAuth, async (_req, res) => {
  res.set('Cache-Control', 'private, max-age=300');
  return res.json({ roles: roleTags() });
});

meRouter.get('/agent-profile', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });

    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('workspace_members')
      .select('job_role, job_roles, agent_prefs')
      .eq('workspace_id', workspaceId)
      .eq('user_id', req.internalUserId)
      .maybeSingle();
    if (error) throw error;

    return res.json({
      job_role:           data?.job_role ?? null,
      // The member's ASSIGNED role(s). Named member_roles to avoid colliding with the
      // job_roles field below, which is the list of ALL selectable roles for the dropdown.
      member_roles:       Array.isArray(data?.job_roles) && data.job_roles.length ? data.job_roles : (data?.job_role ? [data.job_role] : []),
      agent_prefs:        data?.agent_prefs ?? {},
      job_roles:          JOB_ROLES,
    });
  } catch (err) {
    console.error('[GET /api/me/agent-profile]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ─── Notification preferences, per member ───────────────────────────────────
//
// Same scoping as the agent profile: (workspace, member). Stored as an opaque
// JSON blob whose shape is owned by the frontend Settings → Notifications
// section, so we can add categories/channels without a schema change. NULL means
// "never set" — the frontend applies its own all-on defaults.

const MAX_PREFS_BYTES = 8000; // a comfortable ceiling; the real payload is ~1KB

// GET /api/me/notification-prefs?workspaceId=…
meRouter.get('/notification-prefs', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });

    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('workspace_members')
      .select('notification_prefs')
      .eq('workspace_id', workspaceId)
      .eq('user_id', req.internalUserId)
      .maybeSingle();
    if (error) throw error;

    return res.json({ notification_prefs: data?.notification_prefs ?? null });
  } catch (err) {
    console.error('[GET /api/me/notification-prefs]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/me/notification-prefs — body { workspaceId, notification_prefs }
// The whole prefs object is replaced (the frontend always sends the full shape).
meRouter.patch('/notification-prefs', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, notification_prefs } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    if (notification_prefs === undefined) return res.status(400).json({ error: 'nothing_to_update' });
    if (notification_prefs !== null && (typeof notification_prefs !== 'object' || Array.isArray(notification_prefs))) {
      return res.status(400).json({ error: 'invalid_prefs' });
    }
    if (notification_prefs !== null && JSON.stringify(notification_prefs).length > MAX_PREFS_BYTES) {
      return res.status(413).json({ error: 'prefs_too_large' });
    }

    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('workspace_members')
      .update({ notification_prefs })
      .eq('workspace_id', workspaceId)
      .eq('user_id', req.internalUserId)
      .select('notification_prefs')
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'membership_not_found' });

    return res.json({ notification_prefs: data.notification_prefs ?? null });
  } catch (err) {
    console.error('[PATCH /api/me/notification-prefs]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// PATCH /api/me/agent-profile — body { workspaceId, job_role?, agent_prefs? }
// Only the fields present are written, so saving the role doesn't wipe the notes.
meRouter.patch('/agent-profile', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, job_role, agent_prefs } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });

    const patch = {};

    if (job_role !== undefined) {
      // Empty string clears the role rather than storing ''.
      const v = job_role === null || job_role === '' ? null : String(job_role);
      if (v !== null && !JOB_ROLES.includes(v)) {
        return res.status(400).json({ error: 'invalid_job_role', valid: JOB_ROLES });
      }
      patch.job_role = v;
    }

    // agent_instructions / agent_name / agent_rules are deliberately NOT accepted any more.
    //
    // The Behaviour surface is gone: how someone wants to be worked with is LEARNED
    // (lib/memoryExtract.mjs), not typed into a form before they have seen a single answer.
    // Accepting a write here would let a stale client set a field nothing reads — which looks
    // like it worked and silently does nothing, the worst of both. Ignored rather than
    // rejected, so an old tab saving its whole form still saves the parts that are real.
    //
    // The columns and every existing value are untouched. Nothing is deleted on anyone's
    // behalf, and turning the surface back on would be a revert, not a recovery.

    if (agent_prefs !== undefined) {
      const v = sanitizePrefs(agent_prefs);
      if (v === undefined) return res.status(400).json({ error: 'invalid_prefs' });
      patch.agent_prefs = v;
    }

    if (Object.keys(patch).length === 0) return res.status(400).json({ error: 'nothing_to_update' });

    const supabase = getSupabaseClient();
    const { data, error } = await supabase
      .from('workspace_members')
      .update(patch)
      .eq('workspace_id', workspaceId)
      .eq('user_id', req.internalUserId)
      .select('job_role, agent_prefs')
      .maybeSingle();
    if (error) throw error;
    if (!data) return res.status(404).json({ error: 'membership_not_found' });

    return res.json({
      job_role:           data.job_role ?? null,
      agent_prefs:        data.agent_prefs ?? {},
    });
  } catch (err) {
    console.error('[PATCH /api/me/agent-profile]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/me
meRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { user, team } = await ensureUserAndTeam(req.user);

    // Auto-accept pending invitation if user is not yet in team_members
    if (team) {
      const { data: existingMember } = await supabase
        .from('team_members')
        .select('id')
        .eq('team_id', team.id)
        .eq('user_id', user.id)
        .maybeSingle();

      if (!existingMember) {
        const { data: pendingInvitation } = await supabase
          .from('team_invitations')
          .select('*')
          .eq('email', user.email.toLowerCase())
          .eq('status', 'pending')
          .eq('team_id', team.id)
          .maybeSingle();

        if (pendingInvitation && new Date(pendingInvitation.expires_at) >= new Date()) {
          const memberRole = pendingInvitation.role || 'member';

          const { error: memberError } = await supabase.from('team_members').insert({
            team_id: team.id,
            user_id: user.id,
            role: memberRole,
          });

          if (!memberError) {
            const { data: allWorkspaces } = await supabase
              .from('workspaces')
              .select('id')
              .eq('team_id', team.id);

            if (allWorkspaces?.length > 0) {
              const workspaceRole = ['founder', 'owner', 'admin'].includes(memberRole)
                ? 'admin'
                : memberRole === 'member' ? 'member' : 'viewer';

              await Promise.allSettled(
                allWorkspaces.map(ws =>
                  supabase.from('workspace_members').insert({
                    workspace_id: ws.id,
                    user_id: user.id,
                    role: workspaceRole,
                  }).select().single()
                )
              );
            }

            await supabase.from('team_invitations').update({
              status: 'accepted',
              accepted_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            }).eq('id', pendingInvitation.id);

            if (!user.onboarding_completed_at) {
              await supabase.from('users').update({
                onboarding_completed_at: new Date().toISOString(),
              }).eq('id', user.id);
            }
          }
        }
      }
    }

    // Is founder?
    let isFounder = false;
    if (team) {
      const { data: membership } = await supabase
        .from('team_members')
        .select('role')
        .eq('team_id', team.id)
        .eq('user_id', user.id)
        .eq('role', 'founder')
        .maybeSingle();
      isFounder = !!membership;
    }

    // Get user's workspaces. `role` rides along so /me can report the caller's
    // role IN the workspace they're actually viewing — the manager/rep axis the
    // role-gated surfaces (Reporting, My Studio) key off. Without it every real
    // session resolved to null and both surfaces rendered for everyone.
    const { data: memberships, error: membershipsError } = await supabase
      .from('workspace_members')
      .select('workspace_id, role, workspaces:workspace_id(*)')
      .eq('user_id', user.id);

    let workspace = null;
    let workspaceRole = null;
    const workspaceId = req.query.workspace_id;

    // Default workspace picker. When a user belongs to several workspaces (e.g. an
    // invited teammate joined a team that has a real workspace plus a leftover/empty
    // one), prefer an ONBOARDED workspace (business_type set) over whatever Postgres
    // returns first — otherwise they land on a junk/not-onboarded workspace and see
    // the onboarding gate + "not a member"-flavoured failures on the real one.
    // Picks the MEMBERSHIP (not just the workspace) so the caller's role in the
    // one they land on travels with it. A membership matched by business_type or
    // by id always carries its workspace, so this keeps the previous semantics.
    const pickDefault = () =>
      memberships.find(m => m.workspaces?.business_type) || memberships[0];

    if (!membershipsError && memberships?.length > 0) {
      let membership;
      if (workspaceId) {
        const selected = memberships.find(m => String(m.workspaces?.id) === String(workspaceId));
        membership = selected || pickDefault();
      } else {
        membership = pickDefault();
      }
      workspace = membership?.workspaces || null;
      workspaceRole = membership?.role ?? null;
      if (workspace?.id) userActiveWorkspace.set(user.id, workspace.id);

      // Lazy country backfill — first authenticated /me call after the
      // 2026_05_26_workspace_country migration populates the field for
      // existing workspaces, and captures it for new signups. Fully
      // non-blocking: failures are swallowed.
      if (workspace?.id && !workspace.country) {
        const country = getCountryFromRequest(req);
        if (country) {
          supabase
            .from('workspaces')
            .update({ country })
            .eq('id', workspace.id)
            .then(({ error }) => { if (!error) workspace.country = country; });
        }
      }
    }

    // The team that owns the workspace being viewed. `team` above is the ACCOUNT's home team,
    // and the two differ when someone is a member of another company's workspace — an operator
    // setting a client up (GET-241). Every "which team is this" surface (rail name, Members,
    // Invite, the team-name field) means this one; reading `team` there sent an invite for the
    // client's founder into the operator's own company.
    // Read fresh every time (GET-1235): `team` comes from the 30-second identity cache, so a
    // rename saved a moment ago came back with the old name and the app put it straight back.
    let workspaceTeam = team ? { id: team.id, name: team.name } : null;
    const workspaceTeamId = workspace?.team_id ?? team?.id ?? null;
    if (workspaceTeamId) {
      const { data: wt } = await supabase
        .from('teams').select('id, name').eq('id', workspaceTeamId).maybeSingle();
      if (wt) workspaceTeam = { id: wt.id, name: wt.name };
    }

    // Founders complete onboarding via the wizard, which writes onboarding_completed_at.
    // Invited members skip the wizard entirely, so they're considered onboarded on first /me.
    const onboardingCompleted = isFounder ? !!user.onboarding_completed_at : true;

    // Trial status
    let trialActive = false;
    let trialEndsAt = null;
    if (team) {
      const { data: subscription } = await supabase
        .from('subscriptions')
        .select('status, trial_ends_at')
        .eq('team_id', team.id)
        .maybeSingle();

      if ((subscription?.status === 'trial' || subscription?.status === 'trialing') && subscription?.trial_ends_at) {
        const endsAt = new Date(subscription.trial_ends_at);
        trialActive = endsAt > new Date();
        trialEndsAt = subscription.trial_ends_at;
      }
    }

    // Never report is_admin=true to the client unless the account is also on the
    // env allowlist (empty on self-host). The admin nav + routes are operator-only,
    // so a self-hoster who flips users.is_admin in their own DB still won't see the
    // admin surface. The API (requireAdmin) enforces the same allowlist server-side.
    const safeUser = user
      ? { ...user, is_admin: isAdminEmail(user.email) && user.is_admin === true }
      : user;

    return res.json({
      user: safeUser,
      team,
      workspace,
      // The team that owns `workspace` (see above). Equal to `team` unless the caller is a
      // member of a workspace another team owns. The frontend reads it via lib/activeTeam.ts.
      workspace_team: workspaceTeam,
      // The caller's role in `workspace` (owner | admin | member | viewer), read
      // straight off workspace_members. Drives the manager/rep split in the UI
      // (lib/roles.ts). Null when the user has no membership row — roleOf() then
      // resolves to null and surfaces stay visible rather than vanishing.
      // NOTE: this is a UI axis, not an access boundary — the API does not
      // enforce roles, so nothing here should be treated as a permission gate.
      workspace_role: workspaceRole,
      onboarding_completed: onboardingCompleted,
      is_founder: isFounder,
      trial: {
        is_active: trialActive,
        ends_at: trialEndsAt,
      },
      // Self-host unlocks everything: SELF_HOSTED=true turns off billing and
      // plan enforcement in the UI too, mirroring the API bypass in access.mjs.
      billing_enabled: !isSelfHosted() && process.env.BILLING_ENABLED !== 'false' && !!process.env.STRIPE_SECRET_KEY,
      plan_enforcement: !isSelfHosted() && process.env.PLAN_ENFORCEMENT !== 'false',
      self_hosted: isSelfHosted(),
      // Self-host: the integrations whose OAuth app this install has not registered yet, so the
      // Integrations page shows them as "Needs setup" instead of a Connect that can only fail (GET-837).
      ...(isSelfHosted() ? { integrations_needing_setup: integrationStatus().filter((i) => !i.ready).map((i) => i.id) } : {}),
      // Running build, for the self-host "update available" widget. Set by
      // update.sh (APP_COMMIT=$(git rev-parse --short HEAD)).
      app_commit: process.env.APP_COMMIT || null,
      // The release a prebuilt-image install runs (ROOT_VERSION, passed in by
      // docker-compose.release.yaml as APP_VERSION). The sidebar shows it (GET-1727).
      app_version: process.env.APP_VERSION || null,
    });
  } catch (err) {
    if (err?.code === 'SIGNUPS_DISABLED') {
      // Past the free seats (team licence) is its own answer, so the app can say who to talk to.
      return res.status(403).json({ error: 'signups_disabled', message: err.message });
    }
    console.error('[ME_ROUTE_ERROR]', err);
    return res.status(500).json({ error: 'internal_error', ...(process.env.NODE_ENV !== 'production' && { detail: String(err.message || err) }) });
  }
});

// ─── Memory, per member ─────────────────────────────────────────────────────
//
// What the agent has learned about THIS person: their role, how they want to be
// answered, corrections that should stick. Rows live in account_memory scoped
// entity = owner = the member, which is what makes them private — a workspace admin
// has no read path to a colleague's preferences, and that is deliberate. This is a
// team product, not a personal assistant: memory about a person belongs to them.

/** GET /api/me/memory?workspaceId= — everything remembered about you, newest first. */
meRouter.get('/memory', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const me = req.internalUserId;
    if (!me) return res.status(401).json({ error: 'no_member' });

    const [{ data: rows }, { data: member }, { data: user }, { data: ws }] = await Promise.all([
      supabase.from('account_memory')
        .select('id, text, source, captured_at')
        .eq('workspace_id', workspaceId).eq('entity_id', me).eq('owner_user_id', me)
        .order('captured_at', { ascending: false }).limit(200),
      supabase.from('workspace_members').select('agent_prefs, job_role, job_roles')
        .eq('workspace_id', workspaceId).eq('user_id', me).maybeSingle(),
      supabase.from('users').select('name').eq('id', me).maybeSingle(),
      supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle(),
    ]);

    // The FOUNDATION. Who you are and what you do is already on your profile and already
    // reaches the agent every turn (buildMemberBlock) — it was never something memory had
    // to overhear you say. Showing it here means the page opens as "who am I to this
    // agent" from day one, with learned facts accruing on top of it rather than from
    // nothing. Marked `profile` so the page can say it came from your settings, not a guess.
    const roleKeys = Array.isArray(member?.job_roles) && member.job_roles.length
      ? member.job_roles
      : (member?.job_role ? [member.job_role] : []);
    const roleLabel = roleKeys.map(r => JOB_ROLE_LABEL[r] ?? r).filter(Boolean).join(', ');
    const profileBullets = [
      user?.name ? { label: 'Name', value: user.name } : null,
      roleLabel ? { label: 'Role', value: roleLabel } : null,
      ws?.name ? { label: 'Company', value: ws.name } : null,
    ].filter(Boolean);

    const cached = member?.agent_prefs?.memory_overview ?? null;
    const count = (rows ?? []).length;
    // `text` is the shape the first version cached; a profile written then still renders
    // as one unnamed section instead of vanishing, and refreshes to the new shape on the
    // next rebuild.
    const profile = cached?.profile
      ?? (cached?.text ? { bullets: [], sections: [{ title: 'Overview', text: cached.text }] } : null);
    return res.json({
      enabled: member?.agent_prefs?.memory_enabled !== false,   // default ON
      memories: rows ?? [],
      profile_bullets: profileBullets,
      overview: profile,
      // The client rebuilds when this is true, so opening Settings never waits on a
      // model call — and a stale profile never outlives the facts it was drawn from.
      overview_stale: count >= 3 && cached?.fact_count !== count,
    });
  } catch (err) {
    console.error('[GET /api/me/memory]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

/** PATCH /api/me/memory — { workspaceId, enabled } turns learning on or off. Off stops
 *  new writes; it does NOT delete what's there, because "pause" and "forget" are
 *  different intentions and conflating them loses work nobody asked to lose. */
meRouter.patch('/memory', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId, enabled } = req.body ?? {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    if (typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled_required' });
    const supabase = getSupabaseClient();
    const me = req.internalUserId;
    if (!me) return res.status(401).json({ error: 'no_member' });

    const { data: member } = await supabase.from('workspace_members').select('agent_prefs')
      .eq('workspace_id', workspaceId).eq('user_id', me).maybeSingle();
    const prefs = { ...(member?.agent_prefs ?? {}), memory_enabled: enabled };
    const { error } = await supabase.from('workspace_members').update({ agent_prefs: prefs })
      .eq('workspace_id', workspaceId).eq('user_id', me);
    if (error) throw error;
    return res.json({ enabled });
  } catch (err) {
    console.error('[PATCH /api/me/memory]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

const FREE_MAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'icloud.com',
  'yahoo.com', 'proton.me', 'protonmail.com', 'live.com', 'me.com', 'gmx.de', 'gmx.net', 'web.de',
]);

function cleanHost(raw) {
  if (!raw) return null;
  const host = String(raw).trim().toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/^www\./, '')
    .split('/')[0]
    .split(':')[0];
  return host && host.includes('.') ? host : null;
}

function domainOfEmail(email) {
  if (!email || typeof email !== 'string') return null;
  const at = email.lastIndexOf('@');
  if (at < 0) return null;
  return cleanHost(email.slice(at + 1));
}

function buildCompanyDomains(website, ownDomainRows = []) {
  const domains = new Set();
  const wsHost = cleanHost(website);
  if (wsHost && !FREE_MAIL_DOMAINS.has(wsHost)) domains.add(wsHost);
  for (const r of ownDomainRows ?? []) {
    const h = cleanHost(r?.domain);
    if (h && !FREE_MAIL_DOMAINS.has(h)) domains.add(h);
  }
  return domains;
}

function classifyMailboxKind(email, companyDomains) {
  const d = domainOfEmail(email);
  if (!d || FREE_MAIL_DOMAINS.has(d)) return 'private';
  for (const cd of companyDomains) {
    if (d === cd || d.endsWith(`.${cd}`)) return 'business';
  }
  return 'private';
}

function connectedMailDetails(conns, me) {
  const allowed = new Set(mailAccounts(conns, me));
  const byEmail = new Map();
  for (const c of conns ?? []) {
    if (c?.owner_user_id && c.owner_user_id !== me) continue;
    const email = String(c?.account_email ?? '').trim().toLowerCase();
    if (!email || !allowed.has(email) || byEmail.has(email)) continue;
    byEmail.set(email, {
      email,
      provider: c?.provider?.name || null,
    });
  }
  for (const email of allowed) {
    if (!byEmail.has(email)) byEmail.set(email, { email, provider: null });
  }
  return [...byEmail.values()];
}

function resolveMailboxModes(accounts, companyDomains, { privateDefault, businessDefault, overrides = {}, legacyPersonal = new Set() }) {
  return accounts.map(({ email, provider }) => {
    const kind = classifyMailboxKind(email, companyDomains);
    const defaultMode = kind === 'business' ? businessDefault : privateDefault;
    let mode = defaultMode;
    let overridden = false;
    if (overrides[email] === 'private' || overrides[email] === 'share') {
      mode = overrides[email];
      overridden = true;
    } else if (legacyPersonal.has(email)) {
      mode = 'private';
      overridden = defaultMode !== 'private';
    }
    return {
      email,
      provider,
      kind,
      mode,
      personal: mode === 'private',
      overridden,
    };
  });
}

/**
 * GET/PATCH /api/me/mail?workspaceId= — this person's own inbox visibility settings (GET-1337).
 * Business accounts match the workspace's website / own domains and default to Share.
 * Private accounts default to Private. Each connected account can also be toggled individually.
 */
meRouter.get('/mail', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query?.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const me = req.internalUserId;
    if (!me) return res.status(401).json({ error: 'no_member' });
    const supabase = getSupabaseClient();
    const results = await Promise.all([
      supabase.from('workspace_members').select('personal_addresses, share_meetings, personal_mailboxes, agent_prefs').eq('workspace_id', workspaceId).eq('user_id', me).maybeSingle(),
      supabase.from('workspaces').select('personal_addresses, website').eq('id', workspaceId).maybeSingle(),
      supabase.from('workspace_own_domains').select('domain').eq('workspace_id', workspaceId),
      supabase.from('workflow_provider_connections').select('owner_user_id, account_email, created_at, provider:workflow_providers(name)')
        .eq('workspace_id', workspaceId).eq('owner_user_id', me).order('created_at', { ascending: true }),
    ]);
    if (results[0].error || results[1].error || results[3].error) throw Error('Unable to load mailbox privacy');
    const [{ data: member }, { data: ws }, { data: ownDomains }, { data: conns }] = results;
    if (!member) return res.sendStatus(403);

    const own = member?.personal_addresses ?? null;
    const rawPersonal = personalAddressesOf(own ?? ws?.personal_addresses);
    const privateDefault = rawPersonal === 'share' ? 'share' : 'private';
    const visPrefs = (member?.agent_prefs && typeof member.agent_prefs === 'object' && member.agent_prefs.email_visibility && typeof member.agent_prefs.email_visibility === 'object')
      ? member.agent_prefs.email_visibility
      : {};
    const businessDefault = visPrefs.business_default === 'private' ? 'private' : 'share';
    const overrides = (visPrefs.overrides && typeof visPrefs.overrides === 'object') ? visPrefs.overrides : {};
    const legacyPersonal = new Set((member?.personal_mailboxes ?? []).map(a => String(a).toLowerCase()));
    const companyDomains = buildCompanyDomains(ws?.website, ownDomains ?? []);
    const accounts = connectedMailDetails(conns, me);
    const mailboxes = resolveMailboxModes(accounts, companyDomains, {
      privateDefault,
      businessDefault,
      overrides,
      legacyPersonal,
    });

    return res.json({
      personal_addresses: rawPersonal,
      private_default: privateDefault,
      business_default: businessDefault,
      company_domains: [...companyDomains],
      chosen: !!own,
      // Shared unless turned off: on for everyone since GET-1935, and no longer a setting.
      share_meetings: member?.share_meetings !== false,
      mailboxes,
    });
  } catch (err) {
    console.error('[GET /api/me/mail]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

meRouter.patch('/mail', verifySupabaseAuth, async (req, res) => {
  try {
    const {
      workspaceId,
      personal_addresses,
      private_default,
      business_default,
      share_meetings,
      mailbox,
      personal,
      mode,
    } = req.body ?? {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const nextPrivateDefault = private_default ?? personal_addresses;
    if (nextPrivateDefault !== undefined && !PERSONAL_ADDRESSES.includes(nextPrivateDefault)) {
      return res.status(400).json({ error: 'invalid_personal_addresses' });
    }
    if (business_default !== undefined && !['share', 'private'].includes(business_default)) {
      return res.status(400).json({ error: 'invalid_business_default' });
    }
    if (share_meetings !== undefined && typeof share_meetings !== 'boolean') {
      return res.status(400).json({ error: 'invalid_share_meetings' });
    }
    const nextMailboxPersonal =
      mode === 'private' ? true : mode === 'share' ? false : personal;
    if (mailbox !== undefined && (typeof mailbox !== 'string' || !mailbox.includes('@') || typeof nextMailboxPersonal !== 'boolean')) {
      return res.status(400).json({ error: 'invalid_mailbox' });
    }
    if ([nextPrivateDefault, business_default, share_meetings, mailbox].every(v => v === undefined)) {
      return res.status(400).json({ error: 'nothing_to_change' });
    }
    const me = req.internalUserId;
    if (!me) return res.status(401).json({ error: 'no_member' });
    const supabase = getSupabaseClient();

    const [{ data: member, error: mErr }, { data: ws }, { data: ownDomains }, { data: conns }] = await Promise.all([
      supabase.from('workspace_members').select('personal_addresses, personal_mailboxes, agent_prefs').eq('workspace_id', workspaceId).eq('user_id', me).maybeSingle(),
      supabase.from('workspaces').select('website, personal_addresses').eq('id', workspaceId).maybeSingle(),
      supabase.from('workspace_own_domains').select('domain').eq('workspace_id', workspaceId),
      supabase.from('workflow_provider_connections').select('owner_user_id, account_email, created_at, provider:workflow_providers(name)')
        .eq('workspace_id', workspaceId).eq('owner_user_id', me).order('created_at', { ascending: true }),
    ]);
    if (mErr || !member) return res.status(404).json({ error: 'not_a_member' });

    const companyDomains = buildCompanyDomains(ws?.website, ownDomains ?? []);
    const accounts = connectedMailDetails(conns, me);
    const prevPrefs = (member.agent_prefs && typeof member.agent_prefs === 'object') ? { ...member.agent_prefs } : {};
    const prevVis = (prevPrefs.email_visibility && typeof prevPrefs.email_visibility === 'object') ? { ...prevPrefs.email_visibility } : {};
    const overrides = (prevVis.overrides && typeof prevVis.overrides === 'object') ? { ...prevVis.overrides } : {};
    const legacyPersonal = new Set((member.personal_mailboxes ?? []).map(a => String(a).toLowerCase()));

    const curPrivate = (nextPrivateDefault ?? personalAddressesOf(member.personal_addresses ?? ws?.personal_addresses)) === 'share' ? 'share' : 'private';
    const curBusiness = business_default ?? (prevVis.business_default === 'private' ? 'private' : 'share');

    if (mailbox !== undefined) {
      const address = mailbox.trim().toLowerCase();
      if (!accounts.some(a => a.email === address)) return res.status(404).json({ error: 'not_your_mailbox' });
      overrides[address] = nextMailboxPersonal ? 'private' : 'share';
    }

    const resolvedMailboxes = resolveMailboxModes(accounts, companyDomains, {
      privateDefault: curPrivate,
      businessDefault: curBusiness,
      overrides,
      legacyPersonal,
    });

    // Keep workspace_members.personal_mailboxes 100% in sync with resolved per-mailbox visibility
    // so messagePrivacy.mjs and remark_memory_visibility enforce it immediately.
    const nextPersonalMailboxes = resolvedMailboxes.filter(m => m.mode === 'private').map(m => m.email);

    const update = {
      personal_mailboxes: nextPersonalMailboxes,
      agent_prefs: {
        ...prevPrefs,
        email_visibility: {
          business_default: curBusiness,
          overrides,
        },
      },
    };
    if (nextPrivateDefault !== undefined) update.personal_addresses = nextPrivateDefault;
    if (share_meetings !== undefined) update.share_meetings = share_meetings;

    const { data, error } = await supabase.from('workspace_members').update(update)
      .eq('workspace_id', workspaceId).eq('user_id', me).select('personal_addresses');
    if (error) throw error;
    if (!data?.length) return res.status(404).json({ error: 'not_a_member' });

    forgetMessageViewers(workspaceId);
    if (mailbox !== undefined || nextPrivateDefault !== undefined || business_default !== undefined) {
      const { error: remarkError } = await supabase.rpc('remark_memory_visibility', { p_workspace: workspaceId, p_apply: true });
      if (remarkError) console.warn('[me/mail] memory re-mark failed:', remarkError.message);
    }
    return res.json({
      ok: true,
      private_default: curPrivate,
      business_default: curBusiness,
      company_domains: [...companyDomains],
      mailboxes: resolvedMailboxes,
      ...update,
      ...(nextPrivateDefault !== undefined ? { chosen: true } : {}),
    });
  } catch (err) {
    console.error('[PATCH /api/me/mail]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

/** DELETE /api/me/memory/:id — forget one thing. Scoped to your own rows on the
 *  delete itself, so a guessed id can only ever reach your own memory. */
meRouter.delete('/memory/:id', verifySupabaseAuth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const me = req.internalUserId;
    if (!me) return res.status(401).json({ error: 'no_member' });

    const { error } = await supabase.from('account_memory').delete()
      .eq('id', req.params.id)
      .eq('workspace_id', workspaceId).eq('entity_id', me).eq('owner_user_id', me);
    if (error) throw error;
    return res.status(204).end();
  } catch (err) {
    console.error('[DELETE /api/me/memory/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

/** POST /api/me/memory/overview — rebuild the profile from your facts and cache it. */
meRouter.post('/memory/overview', verifySupabaseAuth, async (req, res) => {
  try {
    const { workspaceId } = req.body ?? {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();
    const me = req.internalUserId;
    if (!me) return res.status(401).json({ error: 'no_member' });

    const built = await buildMemoryOverview(supabase, workspaceId, me);
    if (!built) return res.json({ overview: null });

    const { data: member } = await supabase.from('workspace_members').select('agent_prefs')
      .eq('workspace_id', workspaceId).eq('user_id', me).maybeSingle();
    const prefs = {
      ...(member?.agent_prefs ?? {}),
      // fact_count is stamped even when the profile came back empty, so a workspace with
      // three unusable facts doesn't rebuild on every single page load.
      memory_overview: { profile: built.profile, fact_count: built.factCount, built_at: new Date().toISOString() },
    };
    await supabase.from('workspace_members').update({ agent_prefs: prefs })
      .eq('workspace_id', workspaceId).eq('user_id', me);
    return res.json({ overview: built.profile });
  } catch (err) {
    console.error('[POST /api/me/memory/overview]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// Workspace-wide backfills are administered by owners and admins. Relationship totals
// belong only to the signed-in member, including when the requester is an admin.
const historyKeys = ['mail', 'calendar', 'meetings', 'communication', 'scheduling'];
async function historySettings(req, res) {
  const db = getSupabaseClient();
  const ws = req.query.workspaceId;
  const uid = req.internalUserId;
  if (!uid || typeof ws !== 'string' || !ws) return res.sendStatus(400);
  const member = { workspace_id: ws, user_id: uid };
  const read = async query => {
    const { data, error } = await query;
    if (error) throw error;
    return data;
  };
  try {
    const role = await read(db.from('workspace_members').select('role').match(member).maybeSingle());
    if (!role) return res.sendStatus(403);
    const admin = ['admin', 'owner'].includes(role.role);
    if (req.method === 'PATCH') {
      const { key, value } = req.body ?? {};
      if (key === 'relationships' && typeof value === 'boolean') {
        if (value) await read(db.from('relationship_imports').upsert({...member,status:'selected'}, { ignoreDuplicates: true }));
        else await read(db.from('relationship_imports').delete().match(member));
      } else {
        if (!admin) return res.sendStatus(403);
        const date = key === 'read_from' && (value === null || (typeof value === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) &&
          new Date(value).toISOString().startsWith(value) && Date.parse(value) <= Date.now()));
        if (!date && !(historyKeys.includes(key) && typeof value === 'boolean')) return res.sendStatus(400);
        await read(db.from('import_history_settings').upsert({ workspace_id: ws, [key]: value }));
      }
    }
    const [settings, relationships, jobs, sources] = await Promise.all([
      read(db.from('import_history_settings').select('*').eq('workspace_id', ws).maybeSingle()),
      read(db.from('relationship_imports').select('status,contacts,meetings,updated_at').match(member).maybeSingle()),
      read(db.from('contact_enrichment_jobs').select('status,created_at,updated_at,reason:state->>reason,owner:state->>owner_user_id,progress:state->progress,failed:state->sync_failed_sources')
        .eq('workspace_id', ws).order('created_at', { ascending: false }).limit(30)),
      read(db.from('workflow_provider_connections').select('id,owner_user_id,created_at,account_email,composio_connection_id,provider:workflow_providers(name)')
        .eq('workspace_id', ws).eq('is_verified', true)),
    ]);
    const [{window,selected}, estimateState] = await Promise.all([
      historySelection(db,ws,uid,admin,settings ?? {},sources),
      currentEstimateState(db,ws,uid).catch(() => ({ quote: null, estimating: false, estimateError: null, estimateProgress: null })),
    ]);
    res.set('Cache-Control', 'no-store').json({ admin, settings: settings ?? {}, relationships,
      window, pending: selected.map(c => c.provider.name),
      quote: estimateState.quote, estimating: estimateState.estimating, estimateError: estimateState.estimateError, estimateProgress: estimateState.estimateProgress,
      google: sources.some(s => s.owner_user_id === uid && ['google_calendar','gmail_oauth'].includes(s.provider?.name)),
      sources: [...new Set(sources.filter(s => !s.owner_user_id || s.owner_user_id === uid || admin).map(s => s.provider?.name))],
      jobs: jobs.filter(j => !j.owner || j.owner === uid).slice(0, 5).map(j => ({
        status: j.failed?.length ? 'partial' : j.status, date: j.updated_at,
        sources: Object.entries(j.progress?.sources ?? {}).map(([name, p]) => ({
          name, status: p.status, done: p.done, total: p.total, unit: p.unit,
        })), source: /^connect:[a-z_]+$/.test(j.reason) ? j.reason.slice(8) : 'workspace',
      })) });
  } catch (error) {
    console.error('[import-history]', error.message);
    res.status(500).json({ error: 'history_unavailable' });
  }
}
meRouter.get('/import-history', verifySupabaseAuth, historySettings);
meRouter.patch('/import-history', verifySupabaseAuth, historySettings);

import { currentEstimateState, historyAction, historySelection } from '../../lib/importEstimate.mjs';
meRouter.post('/import-history', verifySupabaseAuth, async (req,res) => {
  try {
    const result = await historyAction(getSupabaseClient(), req.query.workspaceId, req.internalUserId, req.body?.action, req.body?.id);
    res.set('Cache-Control','no-store').status(result?.status === 'estimating' ? 202 : 200).json(result);
  } catch (error) {
    console.error('[import-history POST]', error?.message || error);
    res.status(error.publicMessage ? error.status : 503).json({message:error.publicMessage || 'Could not verify the import. Check recent imports before retrying.'});
  }
});
