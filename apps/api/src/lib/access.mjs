// Server-side feature gating + usage gating.
//
// `requireFeature` blocks a request if the team's current plan does not
// include the named feature. `requireEnrichmentQuota` blocks when the
// month's enrichment allowance is exhausted.
//
// Self-hosted bypass: if SELF_HOSTED=true, every gate passes. There is no
// concept of a paid plan on self-host — operators can do anything.

import { getSupabaseClient, CREDIT_COSTS } from '@useroothq/core';
import { ensureUserAndTeam } from './auth.mjs';
import { requireDataCredits, teamMeters } from './meters.mjs';
import {
  getPlan,
  getPlanFromSubscription,
  hasFeature,
  isSelfHosted,
} from './plans.mjs';

/**
 * The team a request acts on — ONE answer for plan gates, usage and billing (GET-241).
 *
 * When the request names a workspace, it is that workspace's team. `req.workspaceId` is only
 * ever set after the auth middleware has verified membership (or by an API key, which belongs
 * to one workspace), so this never reaches a team the caller isn't in. Otherwise it is the
 * logged-in account's home team.
 *
 * The two differ when someone is a member of a workspace another team owns — an operator
 * setting a client up. Reading the home team there showed the operator's plan, meters and
 * billing inside the client's workspace.
 *
 * Returns { team, user, home }: `home` is the account's own team (null for API-key auth).
 */
export async function resolveRequestTeam(req) {
  const supabase = getSupabaseClient();
  let user = null;
  let home = null;
  if (req.user) ({ user, team: home } = await ensureUserAndTeam(req.user));

  let team = home;
  if (req.workspaceId) {
    const { data: workspace } = await supabase
      .from('workspaces').select('team_id').eq('id', req.workspaceId).maybeSingle();
    if (!workspace && !home) throw new Error('workspace_not_found');
    if (workspace?.team_id && workspace.team_id !== home?.id) {
      const { data: wsTeam } = await supabase.from('teams').select('*').eq('id', workspace.team_id).maybeSingle();
      if (wsTeam) team = wsTeam;
    }
  }
  if (!team) throw new Error('no_team_context');
  return { team, user, home };
}

/**
 * May this caller spend money for / change the billing of `team`? Your home team as before;
 * a team you're a member of through one of its workspaces only if you administer it
 * (founder/owner/admin in team_members). A workspace member of a client is not its payer.
 */
export async function canManageTeamBilling({ team, user, home }) {
  if (!team || !user) return false;
  if (home?.id === team.id) return true;
  const { data: m } = await getSupabaseClient()
    .from('team_members').select('role').eq('team_id', team.id).eq('user_id', user.id).maybeSingle();
  return ['founder', 'owner', 'admin'].includes(m?.role);
}

export async function resolveTeamAndPlan(req) {
  const supabase = getSupabaseClient();
  const { team } = await resolveRequestTeam(req);
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('team_id', team.id)
    .maybeSingle();
  return { team, subscription, plan: getPlanFromSubscription(subscription), supabase };
}

/**
 * Express middleware factory. Blocks the request when the current plan
 * does not enable `feature`. Free on self-host.
 *
 * Usage:
 *   router.post('/sync-now', verifySupabaseAuth, requireFeature('crmSync'), handler);
 */
// Self-host gets everything (GET-1722, 2026-12-02): every feature is open source, so no feature
// is switched off on a self-hosted install and nothing answers cloud_only_feature. A self-hosted
// install is never metered, so this gate passes it through. What stays private is running Root
// Cloud (billing, Clerk, the operator's admin routes), which lives in src/hosted/ and is simply not
// mounted on an open-source build. A feature that needs a key the install has not set (Slack's app,
// Unipile, Recall, Exa, OpenRouter) says so when it is used, never at boot.
export function requireFeature(feature) {
  return async function requireFeatureMiddleware(req, res, next) {
    if (isSelfHosted()) return next();
    try {
      const { plan } = await resolveTeamAndPlan(req);
      req.plan = plan; // stash for downstream handlers (e.g. native-list eligibility)
      if (!hasFeature(plan.id, feature)) {
        return res.status(402).json({
          error: 'feature_not_in_plan',
          feature,
          current_plan: plan.id,
          upgrade_url: '/settings?section=billing',
        });
      }
      return next();
    } catch (err) {
      console.error('[requireFeature]', feature, err);
      return res.status(500).json({ error: 'internal_error' });
    }
  };
}

/**
 * Express middleware: the DATA CREDIT gate in front of an enrichment (GET-1446). Lets the request
 * through while there is room for at least one work email (10 credits); 402 credits_paused when
 * the credits are spent. Only data lookups pause: MCP, the app and usage keep working.
 * `req.enrichRemaining` is how many person lookups the credits left still cover, for bulk caps.
 * Fails open; pass-through on self-host and where billing is off.
 */
export async function requireEnrichmentQuota(req, res, next) {
  if (isSelfHosted()) return next();
  try {
    const supabase = getSupabaseClient();
    const { team } = await resolveRequestTeam(req);
    const gate = await requireDataCredits(supabase, null, CREDIT_COSTS.work_email, { meters: () => teamMeters(supabase, team.id) });
    if (!gate.ok) return res.status(gate.status).json({ ...gate.body, upgrade_url: '/settings?section=billing' });
    const left = gate.credits?.remaining;
    req.enrichRemaining = left == null ? Infinity : Math.floor(left / CREDIT_COSTS.work_email);
    req.creditTeamId = team.id;
    return next();
  } catch (err) {
    console.error('[requireEnrichmentQuota] fail-open:', err?.message || err);
    req.enrichRemaining = Infinity;
    return next();
  }
}

/**
 * LinkedIn connect gate. Given a workspace, resolve its team's plan and report
 * whether another LinkedIn account may be connected: unlimited on every plan, none without one
 * (GET-1445). Self-host bypasses (unlimited).
 *
 * Returns { allowed, limit, used, plan, planName } — callers 402 on !allowed.
 */
export async function checkLinkedinSlot(supabase, workspaceId) {
  if (isSelfHosted()) return { allowed: true, limit: Infinity, used: 0, plan: 'self_hosted', planName: 'Self-hosted' };
  const { data: ws } = await supabase
    .from('workspaces')
    .select('team_id')
    .eq('id', workspaceId)
    .maybeSingle();
  // Unknown workspace — don't block here; downstream auth will reject it.
  if (!ws) return { allowed: true, limit: 0, used: 0, plan: 'api', planName: 'API' };
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('team_id', ws.team_id)
    .maybeSingle();
  const plan = getPlanFromSubscription(subscription);
  // Every plan connects as many LinkedIn accounts as it needs (GET-1445); a workspace with no plan, none.
  const limit = plan.kind === 'none' ? 0 : Infinity;
  const { count } = await supabase
    .from('workspace_linkedin_connections')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId);
  const used = count ?? 0;
  return { allowed: used < limit, limit, used, plan: plan.id, planName: plan.name };
}

/**
 * Throw if the current plan doesn't include the feature.
 * For use inside route handlers that already resolved the team. Mirrors the
 * middleware shape for parity.
 */
export function assertFeature(planId, feature) {
  if (isSelfHosted()) return;
  if (!hasFeature(planId, feature)) {
    const err = new Error(`feature_not_in_plan:${feature}`);
    err.code = 'feature_not_in_plan';
    err.feature = feature;
    err.plan = planId;
    throw err;
  }
}

export { getPlan, hasFeature, isSelfHosted };
