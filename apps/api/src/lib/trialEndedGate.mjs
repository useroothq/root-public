// After a no-card trial ends, every key call stops until they subscribe (GET-1087): MCP, API, CLI,
// reads included. A clear 402, not a 500 or an empty list, so an agent can say what to do. The data
// is kept and answers again the moment they pay. Browsers are not gated here: the app draws a
// subscribe screen, and billing and admin stay reachable. Only /v2/usage passes, so a key can still
// read where it stands. Free rows, paid plans and self-host never match. Fails open, like the meters.
import { blockedReason, dataDeletionAt, getSupabaseClient } from '@useroothq/core';
import { isSelfHosted } from './plans.mjs';

const TTL_MS = 15_000;   // short: paying has to bring the key back at once
const memo = new Map();

async function subscriptionOf(workspaceId) {
  const hit = memo.get(workspaceId);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.sub;
  const supabase = getSupabaseClient();
  const { data: ws } = await supabase.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
  const { data: sub } = ws?.team_id
    ? await supabase.from('subscriptions').select('status, plan_id, trial_ends_at, current_period_end, stripe_subscription_id, is_comp').eq('team_id', ws.team_id).maybeSingle()
    : { data: null };
  memo.set(workspaceId, { sub, at: Date.now() });
  return sub;
}

export const TRIAL_ENDED_BODY = {
  error: 'subscribe_required',
  reason: 'trial_ended',
  message: 'Your Root trial has ended, so everything has stopped. Subscribe to continue: your data is kept for 30 days and comes back the moment you do.',
  subscribe_url: '/billing?upgrade=1',
};

/** A canceled plan past its 7 more days (GET-1455): the same stop, its own words. */
export const PLAN_ENDED_BODY = {
  error: 'subscribe_required',
  reason: 'plan_ended',
  message: 'Your Root plan has ended, so everything has stopped. Subscribe to continue: your data is kept for 30 days and comes back the moment you do.',
  subscribe_url: '/billing?upgrade=1',
};

/** The 402 body for a blocked subscription row, with the date its data is due to be deleted. */
export function blockedBody(sub, now = Date.now()) {
  const reason = blockedReason(sub, now);
  if (!reason) return null;
  return { ...(reason === 'trial_ended' ? TRIAL_ENDED_BODY : PLAN_ENDED_BODY), delete_after: dataDeletionAt(sub, now) };
}

export async function trialEndedGate(req, res, next, { subscription = subscriptionOf, selfHosted = isSelfHosted() } = {}) {
  if (selfHosted || !req.workspaceId || String(req.baseUrl ?? '').startsWith('/v2/usage')) return next();
  try {
    const body = blockedBody(await subscription(req.workspaceId));
    if (body) return res.status(402).json(body);
  } catch (err) {
    console.warn('[trialEndedGate] fail-open:', err?.message);
  }
  return next();
}
