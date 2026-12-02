import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { resolveRequestTeam } from '../../lib/access.mjs';
import { isSelfHosted } from '../../lib/plans.mjs';
import { computeTeamMeters, dailyBody, parseDays, usageBlock, creditsBlock } from '../../lib/meters.mjs';
import { loadTeamUsage } from '../../lib/usageSummary.mjs';
import { usageByKeyHandler } from './apiKeyUsage.mjs';
import { activityHandler, activityCallsHandler, teamActivityHandler, teamMemberHandler } from './apiActivity.mjs';
import { viewsHandler } from './viewLog.mjs';

export const usageRouter = Router();

// GET /api/usage
// The current team's plan and usage: the billing panel, as it stood a moment ago (GET-312).
//
// Every page in the app asks for this on every navigation, and answering it costs a dozen round
// trips — subscription, four meters, an all-time ops RPC, a legacy count, the workspace list. On a
// database that takes ~130ms to answer anything, that was 2.2 seconds in front of every screen.
//
// None of it changes second to second: a plan, a period, an account count. Fifteen seconds of
// memory removes the repeat cost for the burst of calls one navigation makes, while a real change
// (an upgrade, an account crossing the limit) still lands within a page or two. Per team AND per
// workspace, because the answer names a workspace.
const usageCache = new Map();
const USAGE_TTL_MS = 15_000;

/**
 * The billing panel's body for one team. The meters come from loadTeamUsage (lib/usageSummary.mjs),
 * the same read behind GET /v2/usage and whoami's budget line, so the three cannot disagree.
 */
export async function apiUsageBody(supabase, team, reqWorkspaceId) {
  const { subscription, plan, meters } = await loadTeamUsage(supabase, team);

  const { data: workspaces } = await supabase
    .from('workspaces')
    .select('id')
    .eq('team_id', team.id);
  const workspaceCount = workspaces?.length || 0;
  const workspaceId = reqWorkspaceId || workspaces?.[0]?.id;

  return {
    plan: plan.id,
    planName: plan.name,
    // Self-host has no plans. The frontend uses this to stop gating anything —
    // an operator running their own instance can do everything, which mirrors
    // isSelfHosted() on the API side.
    selfHosted: isSelfHosted(),
    subscription: subscription
      ? {
          status: subscription.status,
          current_period_start: subscription.current_period_start,
          current_period_end: subscription.current_period_end,
          cancel_at_period_end: subscription.cancel_at_period_end,
          stripe_subscription_id: subscription.stripe_subscription_id,
        }
      : null,
    // The two meters (GET-1446): usage in dollars at list price, data credits. The billing state
    // (GET /api/billing/state) carries the same blocks.
    usage: usageBlock(meters),
    credits: creditsBlock(meters),
    // Data lookups, as the credit meter counts them (the enrichment count is gone, GET-1446).
    enrichments: {
      used: meters.credits.used,
      included: meters.credits.included,
      remaining: meters.credits.remaining,
    },
    // KEPT FOR THE APP UNTIL ITS PAGES MOVE TO `usage` (GET-1447): the usage meter, in DOLLARS at
    // list price, in the shape the old credit meter had. `unit` says so.
    aiCredits: compatAiCredits(meters),
    workspaces: {
      current: workspaceCount,
      limit: plan.workspaceLimit,
    },
    currentWorkspaceId: workspaceId ?? null,
  };
}

/** The usage meter in the old aiCredits shape (dollars, not credits). Pure. */
export function compatAiCredits(m) {
  const u = m.usage;
  const included = u.included == null ? null : Math.round((u.included + (u.topup ?? 0)) * 100) / 100;
  const percentUsed = included ? Math.round((u.used / included) * 100) : 0;
  return {
    unit: 'usd',
    used: Math.round(u.used * 100) / 100,
    included,
    remaining: u.remaining == null ? null : Math.round(u.remaining * 100) / 100,
    percentUsed,
    state: u.unlimited ? 'ok' : u.paused ? 'restricted' : percentUsed >= 90 ? 'warn' : 'ok',
    periodStart: m.period.start,
    unlimited: !!u.unlimited,
  };
}

usageRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { team } = await resolveRequestTeam(req);
    const { workspaceId: reqWorkspaceId } = req.query;

    const cacheKey = `${team.id}|${reqWorkspaceId ?? ''}`;
    const cached = usageCache.get(cacheKey);
    if (cached && Date.now() < cached.expires) return res.json(cached.body);

    const body = await apiUsageBody(supabase, team, reqWorkspaceId);

    if (usageCache.size > 2000) usageCache.clear();
    usageCache.set(cacheKey, { body, expires: Date.now() + USAGE_TTL_MS });
    return res.json(body);
  } catch (err) {
    return res.status(500).json({
      error: 'internal_error',
      ...(process.env.NODE_ENV !== 'production' && { detail: String(err.message) }),
    });
  }
});

// GET /api/usage/by-key?days=30 — calls and credits per API key (GET-623). See apiKeyUsage.mjs.
usageRouter.get('/by-key', verifySupabaseAuth, usageByKeyHandler);
// GET /api/usage/activity(?window=) and /activity/calls: Settings > API & MCP activity, admins only
// (GET-898). See routes/api/apiActivity.mjs.
usageRouter.get('/activity', verifySupabaseAuth, activityHandler);
usageRouter.get('/activity/calls', verifySupabaseAuth, activityCallsHandler);
usageRouter.get('/team', verifySupabaseAuth, teamActivityHandler);
usageRouter.get('/team/:userId', verifySupabaseAuth, teamMemberHandler);
// GET /api/usage/views: the Logs drawer's Views tab (GET-1220), admins only
usageRouter.get('/views', verifySupabaseAuth, viewsHandler);

// GET /api/usage/daily?days=30 → { days: [{ date, usageUsd, credits }] } (GET-1446)
// Both meters per day, oldest first, every day present: usage in dollars at list price (our models,
// 5x what they cost us), data credits spent. The old one-credit-per-conversation chart
// (/conversations) is gone with the meter it drew.
usageRouter.get('/daily', verifySupabaseAuth, async (req, res) => {
  const days = parseDays(req.query.days);
  if (!days) return res.status(400).json({ error: 'invalid_days', detail: 'days is a whole number from 1 to 90.' });
  try {
    const supabase = getSupabaseClient();
    const { team } = await resolveRequestTeam(req);
    const m = await computeTeamMeters(supabase, team.id, { historyDays: days });
    return res.json(dailyBody(m, days));
  } catch (err) {
    console.error('[GET /api/usage/daily]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
