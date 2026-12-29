// THE TEAM GATE (GET-1869; was the trial-ended stop of GET-1087). Nothing locks a workspace out:
// when its Team trial or plan ends it is on Free. Free keeps the GTM Brain, the audit, the roadmap
// and everything else; the Team surfaces (TEAM_FEATURES: Inbox, Companies, People, the data model,
// connections) answer a clear 402 saying they are part of Team, so an agent can say so instead of
// failing. Browsers are not gated here: the app reads /api/plan and shows the same. Paid plans, the
// running trial and self-host never match. Fails open, like the meters.
import { getSupabaseClient, resolvePlan, planIncludes, TEAM_FEATURE_NAMES } from '@useroothq/core';
import { isSelfHosted } from './plans.mjs';

const TTL_MS = 15_000;   // short: paying has to bring the surface back at once
const memo = new Map();

async function subscriptionOf(workspaceId) {
  const hit = memo.get(workspaceId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.sub;
  const supabase = getSupabaseClient();
  const { data: ws, error: wsErr } = await supabase.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
  if (wsErr) throw new Error(wsErr.message);
  const { data: sub, error } = ws?.team_id
    ? await supabase.from('subscriptions').select('status, plan_id, trial_ends_at, current_period_end, stripe_subscription_id, is_comp').eq('team_id', ws.team_id).maybeSingle()
    : { data: null, error: null };
  if (error) throw new Error(error.message);
  memo.set(workspaceId, { sub, at: Date.now() });
  return sub;
}

/**
 * Which Team feature a key call reaches, from where its router is mounted, or null for everything
 * Free keeps. Connections: starting or changing a sync (reading what is connected stays open).
 */
export function teamFeatureOf(req) {
  const base = String(req.baseUrl ?? '');
  const path = String(req.path ?? '');
  const write = !['GET', 'HEAD', 'OPTIONS'].includes(String(req.method ?? 'GET').toUpperCase());
  if (base.startsWith('/v2/inbox') || base.startsWith('/v2/attention')) return 'inbox';
  if (base.startsWith('/v2/accounts') || base.startsWith('/v2/deals')) return 'companies';
  if (base.startsWith('/v2/people')) return 'people';
  if (base.startsWith('/v2/fields')) return 'data_model';
  if (base.startsWith('/v2/workspace') && write && /^\/(crm-sync|integrations)(\/|$)/.test(path)) return 'connections';
  return null;
}

/** The 402 body for a Team feature on Free: what it is, that the Brain, audit and roadmap still work. */
export function teamRequiredBody(feature, resolved = null) {
  const what = TEAM_FEATURE_NAMES[feature] ?? 'This';
  const ended = !!resolved?.trialEndsAt;
  return {
    error: 'team_required',
    feature,
    plan: 'free',
    message: `${what} is part of Team. ${ended ? 'Your Team trial has ended, so this workspace is on Free' : 'This workspace is on Free'}: the GTM Brain, the audit and the roadmap keep working. Upgrade to Team to use ${what === 'This' ? 'it' : what.charAt(0).toLowerCase() + what.slice(1)}.`,
    upgrade_url: '/billing?upgrade=1',
  };
}

/** The gate for a key call: Free reaching a Team surface gets teamRequiredBody, everything else goes on. */
export async function trialEndedGate(req, res, next, { subscription = subscriptionOf, selfHosted = isSelfHosted() } = {}) {
  if (selfHosted || !req.workspaceId) return next();
  const feature = teamFeatureOf(req);
  if (!feature) return next();
  try {
    const resolved = resolvePlan(await subscription(req.workspaceId));
    if (!planIncludes(resolved, feature)) return res.status(402).json(teamRequiredBody(feature, resolved));
  } catch (err) {
    console.warn('[teamGate] fail-open:', err?.message);
  }
  return next();
}

export { trialEndedGate as teamGate };

/** Kept for the hosted billing route: a Free workspace's paid history read waits for Team. */
export const TRIAL_ENDED_BODY = {
  error: 'team_required',
  feature: 'connections',
  plan: 'free',
  message: 'Reading your history is part of Team. This workspace is on Free: the GTM Brain, the audit and the roadmap keep working. Upgrade to Team to read it.',
  upgrade_url: '/billing?upgrade=1',
};
export const PLAN_ENDED_BODY = TRIAL_ENDED_BODY;

/** Nothing is blocked any more (GET-1869). */
export function blockedBody() { return null; }
