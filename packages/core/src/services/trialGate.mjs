// WHEN THE TEAM TRIAL OR A PLAN ENDS (GET-1087, GET-1455, rewritten for Free in GET-1869).
//
// Nothing locks a workspace out any more. When the 14-day Team trial ends, or a canceled plan's 7
// more days run out, the workspace is on Free (planLevels.mjs resolvePlan): the GTM Brain, the audit
// and the roadmap keep working, the Team surfaces answer "part of Team" (TEAM_FEATURES), and Root's
// paid processing stops (syncing, reading, enrichment). Nothing is deleted.
//
// Here because the API, the worker and the CLI gate all have to give the same answer; plans.mjs
// re-exports these. A row Stripe is billing, a comp and a trial-like row with no end date are not the
// trial. An end date that cannot be read counts as ended.
import { resolvePlan } from '../planLevels.mjs';

/** A no-card trial row, running or ended. */
export function isNoCardTrial(subscription) {
  return !!subscription && subscription.status === 'trialing' && !subscription.stripe_subscription_id
    && !subscription.is_comp && !!subscription.trial_ends_at;
}

/** A no-card trial whose days are up. */
export function trialHasLapsed(subscription, now = Date.now()) {
  if (!isNoCardTrial(subscription)) return false;
  const end = Date.parse(subscription.trial_ends_at);
  return !Number.isFinite(end) || now >= end;
}

/**
 * Is this workspace on Free (GET-1869)? Then Root's paid processing stops: the worker's pulls, the
 * history backfill, enrichment, webhook reads. No row is Free too. The Brain, the audit and the
 * roadmap are not paid processing and keep working.
 */
export function onFreePlan(subscription, now = Date.now()) {
  return resolvePlan(subscription, now).kind === 'free';
}

// ── A CANCELED PLAN (GET-1455) ──────────────────────────────────────────────────────────────────
// When a paid plan ends after a cancel, everything keeps working for CANCELED_GRACE_DAYS more; then
// the workspace is on Free. When the plan ended is the row's current_period_end (the Stripe webhook
// stamps the real end there when the subscription is deleted).

export const CANCELED_GRACE_DAYS = 7;
/** Kept for old callers. Nothing is deleted when a plan ends any more (GET-1869). */
export const DELETE_AFTER_BLOCK_DAYS = null;
const DAY_MS = 86_400_000;

function isCanceledPlan(subscription) {
  return !!subscription && subscription.status === 'canceled' && !subscription.is_comp;
}

/** When a canceled plan's 7 more days run out (ms epoch), or NaN when this is not a canceled plan. */
export function cancelGraceEnds(subscription) {
  if (!isCanceledPlan(subscription)) return NaN;
  const end = Date.parse(subscription.current_period_end ?? '');
  return Number.isFinite(end) ? end + CANCELED_GRACE_DAYS * DAY_MS : NaN;
}

/** A canceled plan inside its 7 more days: it keeps working as before. */
export function inCancelGrace(subscription, now = Date.now()) {
  const ends = cancelGraceEnds(subscription);
  return Number.isFinite(ends) && now < ends;
}

// The old hard stop (GET-1087, GET-1455) is gone: an ended trial or plan is Free. These stay so the
// callers that ask still get an answer, and the answer is always "not blocked, nothing to delete".

/** Never: a workspace is on Free, not blocked (GET-1869). */
export function accessBlocked() { return false; }
/** Never blocked, so no reason. */
export function blockedReason() { return null; }
/** Never blocked. */
export function blockedSince() { return NaN; }
/** Nothing is deleted when a trial or plan ends (GET-1869). */
export function dataDeletionAt() { return null; }
/** Never due. */
export function dataDeletionDue() { return false; }
