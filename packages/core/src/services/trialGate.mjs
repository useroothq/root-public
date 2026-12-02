// THE NO-CARD TRIAL'S END (GET-1087), in one place. When its seven days are up (GET-1445), syncing and
// reading stop and the data stays read-only. Here because the API, the worker and the CLI gate all
// have to give the same answer; plans.mjs re-exports these, and planIsLive, the worker's pulls and
// `root backfill` all ask them. A row Stripe is billing, a comp, every Free row and a trial-like row
// with no end date are not this trial. An end date that cannot be read counts as ended.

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

// ── A CANCELED PLAN (GET-1455) ──────────────────────────────────────────────────────────────────
// When a paid plan ends after a cancel, everything keeps working for CANCELED_GRACE_DAYS more. After
// that the workspace is blocked entirely, like a lapsed trial, until a level is picked. Its data is
// deleted DELETE_AFTER_BLOCK_DAYS after the block; a lapsed trial's too, counted from the trial's
// end. When the plan ended is the row's current_period_end (the Stripe webhook stamps the real end
// there when the subscription is deleted). A canceled row with no readable end is blocked now.

export const CANCELED_GRACE_DAYS = 7;
export const DELETE_AFTER_BLOCK_DAYS = 30;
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

/** Blocked entirely: a lapsed no-card trial, or a canceled plan past its 7 more days. */
export function accessBlocked(subscription, now = Date.now()) {
  if (trialHasLapsed(subscription, now)) return true;
  return isCanceledPlan(subscription) && !inCancelGrace(subscription, now);
}

/** Why it is blocked: 'trial_ended' | 'plan_ended', or null when it is not. */
export function blockedReason(subscription, now = Date.now()) {
  if (!accessBlocked(subscription, now)) return null;
  return trialHasLapsed(subscription, now) ? 'trial_ended' : 'plan_ended';
}

/** When the block began (ms epoch): the trial's end, or the end of a canceled plan's 7 days. NaN when unknown. */
export function blockedSince(subscription, now = Date.now()) {
  if (!accessBlocked(subscription, now)) return NaN;
  if (trialHasLapsed(subscription, now)) return Date.parse(subscription.trial_ends_at);
  return cancelGraceEnds(subscription);
}

/** When this workspace's data is due to be deleted (ISO), or null when it is not blocked or the date is unknown. */
export function dataDeletionAt(subscription, now = Date.now()) {
  const since = blockedSince(subscription, now);
  return Number.isFinite(since) ? new Date(since + DELETE_AFTER_BLOCK_DAYS * DAY_MS).toISOString() : null;
}

/** Its data is due to be deleted now. */
export function dataDeletionDue(subscription, now = Date.now()) {
  const at = dataDeletionAt(subscription, now);
  return !!at && now >= Date.parse(at);
}
