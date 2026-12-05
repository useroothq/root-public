// A team's usage for the current billing period — ONE read behind the billing panel
// (GET /api/usage), the public API (GET /v2/usage) and the budget line on
// GET /v2/workspace/whoami, so an agent and the person paying can never see two numbers.
//
// The retrieval and active-account meters are gone (GET-1444). The two meters that can pause work
// (GET-1446) come from lib/meters.mjs: usage in dollars at list price (our models) and data credits
// (providers).

import { getPlanFromSubscription, isSelfHosted } from './plans.mjs';
import { teamMeters } from './meters.mjs';

/** The raw meters, as the billing panel reads them. */
export async function loadTeamUsage(supabase, team) {
  const { data: subscription } = await supabase
    .from('subscriptions')
    .select('*')
    .eq('team_id', team.id)
    .maybeSingle();

  const plan = getPlanFromSubscription(subscription);
  const meters = await teamMeters(supabase, team.id, { subscription });
  return { subscription, plan, periodStart: meters.period.start, meters };
}

const r2 = (n) => (n == null ? null : Math.round(Number(n) * 100) / 100);

/** GET /v2/usage — snake_case, nulls for "unlimited". */
export function publicUsage(u) {
  const { subscription, plan, meters: m } = u;
  return {
    plan: { id: plan.id, name: plan.name },
    level: m.resolved.kind === 'level' ? { id: m.resolved.level.id, name: m.resolved.level.name } : null,
    trial: m.resolved.kind === 'trial' ? { active: !m.resolved.ended, ends_at: m.resolved.endsAt ?? null } : null,
    self_hosted: isSelfHosted(),
    subscription_status: subscription?.status ?? null,
    period: { start: m.period.start, end: m.period.end },
    // The conversations Root read this period (GET-1795): THE plan meter. Paused at the allowance:
    // reading new conversations waits; MCP and the app keep working. Null when there is no limit.
    conversations: {
      included: m.conversations?.included ?? null,
      used: m.conversations?.used ?? 0,
      left: m.conversations?.remaining ?? null,
      paused: !m.unlimited && !!m.conversations?.paused,
      unlimited: m.conversations ? !!m.conversations.unlimited : true,
      by_kind: m.conversations?.byKind ?? null,
    },
    // Our model work other than reading, in dollars at list price: a safety ceiling (GET-1795).
    // Paused at zero: workflow AI steps, brain research and signal analysis wait.
    usage: {
      included_usd: r2(m.usage.included),
      topup_usd: r2(m.usage.topup),
      used_usd: r2(m.usage.used),
      left_usd: r2(m.usage.remaining),
      expires_at: m.usage.expiresAt ?? null,
      paused: !m.unlimited && !!m.usage.paused,
      unlimited: !!m.usage.unlimited,
      by_category: m.usage.byCategory,
    },
    // Data credits (work emails, phone numbers, research, signals on tracked accounts).
    credits: {
      included: m.credits.included,
      topup: m.credits.topup,
      used: m.credits.used,
      left: m.credits.remaining,
      expires_at: m.credits.expiresAt ?? null,
      paused: !m.unlimited && !!m.credits.paused,
      unlimited: !!m.credits.unlimited,
      by_category: m.credits.byCategory,
    },
  };
}

/** The budget line on whoami — what an agent needs before it spends. Null = unlimited. */
export function usageBudget(u) {
  const full = publicUsage(u);
  return {
    plan: full.level?.id ?? (full.trial ? 'trial' : full.plan.id),
    period_start: full.period.start,
    period_end: full.period.end,
    conversations_left: full.conversations.unlimited ? null : full.conversations.left,
    conversations_paused: full.conversations.paused,
    usage_left_usd: full.usage.unlimited ? null : full.usage.left_usd,
    usage_paused: full.usage.paused,
    credits_left: full.credits.unlimited ? null : full.credits.left,
    credits_paused: full.credits.paused,
  };
}
