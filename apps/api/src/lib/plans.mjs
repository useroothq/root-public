/**
 * Root plans: ONE PLAN, PRICED PER WORKSPACE, AT LEVELS (GET-1445, pricing of 2026-11-19).
 *
 * The catalogue (levels, the trial, the Stripe price env per level) lives in
 * packages/core/src/planLevels.mjs, which the worker and the app read too. This file turns a
 * `subscriptions` row into a plan the api works with. The gates every AI action and data lookup
 * asks are the two meters' (lib/meters.mjs: requireUsage, requireDataCredits, GET-1446).
 *
 * Every workspace is on Free, the 14-day Team trial, or a level (Team, a legacy level, white_glove,
 * enterprise). Free has the GTM Brain, the audit and the roadmap; Team, the trial and every level add
 * TEAM_FEATURES (Inbox, Companies, People, the data model, connections; GET-1864). Unlimited
 * teammates, no record limit. What a level changes beyond that is what it includes each month.
 *
 * Self-hosted (SELF_HOSTED=true, or an open-source build) bypasses all metering: the operator
 * brings their own model key and pays their own bill. There is no licence.
 */

import {
  isNoCardTrial, trialHasLapsed, inCancelGrace,
  LEVELS, ENTERPRISE, TRIAL, PLAN_IDS as CATALOGUE_PLAN_IDS, LEGACY_PLAN_IDS as CATALOGUE_LEGACY_PLAN_IDS,
  normalizeLevelPlanId, levelById, planDisplayName, resolvePlan, stripePriceIdFor, levelIdFromPriceId,
  BACKFILL_DAYS, DEFAULT_BACKFILL_DAYS,
} from '@useroothq/core';
import { HAS_HOSTED } from './hosted.mjs';

/** Every plan id a subscription row may carry: level_1..level_5, white_glove, enterprise, trial. */
export const PLAN_IDS = CATALOGUE_PLAN_IDS;

/** Every id we ever wrote, pointed at the level it became (custom → level_5). Free is not a plan. */
export const LEGACY_PLAN_IDS = CATALOGUE_LEGACY_PLAN_IDS;

/** The id a workspace with no plan reports. Never written to a row. */
export const NO_PLAN_ID = 'free';

/** What to call this plan in front of a customer: "Level 3", "Trial", "No plan". */
export function planName(planId) {
  return planDisplayName(planId);
}

/**
 * How many automations a workspace may keep, by plan. null = unlimited: every level and the trial
 * have the whole product. A workspace with no plan keeps none running (it is not reading).
 */
export function automationLimit(planId) {
  return normalizePlanId(planId) === NO_PLAN_ID ? 0 : null;
}

/** Whether this plan may build an automation that makes `artifact`. Every plan makes every artifact. */
export function canMakeArtifact(planId, artifact) {
  if (!artifact) return true;
  return normalizePlanId(planId) !== NO_PLAN_ID;
}

/**
 * HISTORY BACKFILL WINDOW, in days: how far back a backfill READS conversations, set by the plan
 * (GET-1796): the trial and level 1 read 90, level 2 (Team) and up 180, White Glove and Enterprise
 * 730, no plan 90. Nobody picks it. One copy in @useroothq/core (backfillWindow.mjs), which the
 * worker's history enricher reads too.
 */
export const BACKFILL_WINDOW_DAYS = Object.freeze(Object.fromEntries(
  [...PLAN_IDS, NO_PLAN_ID].map((id) => [id, BACKFILL_DAYS[id] ?? DEFAULT_BACKFILL_DAYS])));

// ── Features ────────────────────────────────────────────────────────────────
//
// Every level has the whole product. The map stays because callers ask hasFeature(plan, name), and
// because an open-source build still hides what needs Cloud (CLOUD_ONLY_FEATURES in access.mjs, a
// deployment boundary, not a price). Nothing here is false.
const EVERYTHING = Object.freeze({
  activities: true, accounts: true, dashboards: true, icp: true, graph: true, integrations: true,
  install: true, webhooks: true, foundations: true, adoption: true, contextualization: true,
  icpScoring: true, forecasting: true, publicSignalExtraction: true,
  crmSync: true, tasks: true, automations: true, knowledge: true,
  insights: true, inAppAgent: true, skills: true, ownPostgres: true, slack: true, slackReading: true,
  supportTier: 'priority',
});

/** The integrations a plan feature would gate, by provider name. Every plan has both. */
export const GATED_INTEGRATIONS = { slack: 'slack', slack_personal: 'slackReading' };

/**
 * A plan as the api works with it. The meters (lib/meters.mjs, GET-1446) read the level's allowance
 * from the catalogue (allowanceOf); usageUsdPerMonth and creditsPerMonth here are the same numbers,
 * for display.
 */
function planOf(id) {
  if (id === TRIAL.id) {
    return {
      id: TRIAL.id, kind: 'trial', name: TRIAL.name, monthlyPriceUsd: 0,
      usageUsdPerMonth: TRIAL.usageUsd, creditsPerMonth: TRIAL.credits,
      metered: true,
      ...UNLIMITED_SHAPE, stripePriceEnv: null, features: EVERYTHING,
    };
  }
  const level = levelById(id);
  if (!level) {
    return {
      id: NO_PLAN_ID, kind: 'free', name: 'Free', monthlyPriceUsd: 0,
      usageUsdPerMonth: 0, creditsPerMonth: 0, metered: true,
      ...UNLIMITED_SHAPE, stripePriceEnv: null, features: EVERYTHING,
    };
  }
  return {
    id: level.id, kind: 'level', name: level.name, rank: level.rank, monthlyPriceUsd: level.priceUsd,
    usageUsdPerMonth: level.includedUsageUsd, creditsPerMonth: level.includedCredits,
    // Enterprise is quoted: a number to show, never a gate.
    metered: level.id !== ENTERPRISE.id,
    ...UNLIMITED_SHAPE, stripePriceEnv: level.stripePriceEnv, features: EVERYTHING,
  };
}

// Unlimited teammates and workspaces on every plan. Enrichment spends data credits (GET-1446).
const UNLIMITED_SHAPE = Object.freeze({
  memberLimit: null, workspaceLimit: null,
});

/** Every plan, by id, plus 'none'. */
export const PLANS = Object.freeze(Object.fromEntries([...PLAN_IDS, NO_PLAN_ID].map((id) => [id, planOf(id)])));

/** A plan id as written today, from any id ever written. 'free' when it names no paid plan (junk included). */
export function normalizePlanId(input) {
  if (input && typeof input === 'object' && 'id' in input) input = input.id;
  return normalizeLevelPlanId(input) ?? NO_PLAN_ID;
}

/**
 * The old two-way split ('api' self-serve, 'custom' operated) is gone (GET-1446): one plan, one
 * layout. Every plan answers 'api', Enterprise included, so nothing (layout, history mode, alerts)
 * can differ by it. What does differ is whether a plan is metered (`plan.metered`, not Enterprise).
 * Kept as functions so their callers need no change.
 */
export function planTier() {
  return 'api';
}

/** Always true: one layout for every plan (see planTier). */
export function isApiTier() {
  return true;
}

export function getPlan(planId) {
  return PLANS[normalizePlanId(planId)];
}

/**
 * Resolve a Stripe price id back to the level it bills (STRIPE_PRICE_LEVEL_1..5, STRIPE_PRICE_WHITE_GLOVE).
 * The SOURCE OF TRUTH for what a subscription is on: metadata is only set at our checkout and does
 * not change when a customer switches price in the Stripe Customer Portal. Null when no level's
 * configured price matches (the caller falls back to metadata).
 */
export function planIdFromPriceId(priceId) {
  return levelIdFromPriceId(priceId, process.env);
}

/** THE TEAM TRIAL: 14 days from signup, no card (packages/core planLevels TRIAL, GET-1869). */
export const TRIAL_DAYS = TRIAL.days;

// Both answers live in @useroothq/core (services/trialGate.mjs): the worker asks the same two.
export { isNoCardTrial };
export const trialHasEnded = trialHasLapsed;

/**
 * How long a failed payment keeps working (GET-539), counted from the failure (GET-698): the
 * webhook stamps `past_due_since`; a row without it falls back to the period end.
 */
export const PAST_DUE_GRACE_DAYS = 7;

/**
 * DOES THIS WORKSPACE HAVE TEAM? (GET-539, GET-1869) Live means Root's paid processing runs: syncing,
 * reading, enrichment. Free is not live, and is never locked out either.
 *
 *   comped            → live (on level 5).
 *   Free              → not live (a Free row, an ended trial, an unknown id, no row).
 *   active / trialing → live, until the trial's 14 days are up.
 *   past_due          → live for PAST_DUE_GRACE_DAYS from the failure.
 *   canceled          → live for CANCELED_GRACE_DAYS after the plan ended (GET-1455), then not.
 *   unpaid, incomplete, incomplete_expired → not live.
 */
export function planIsLive(subscription, now = Date.now()) {
  if (!subscription) return false;
  if (subscription.is_comp) return true;
  if (trialHasEnded(subscription, now)) return false;
  if (inCancelGrace(subscription, now)) return true;
  if (resolvePlan(subscription, now).kind === 'free') return false;
  const status = subscription.status;
  if (status === 'active' || status === 'trialing' || status === 'trial') return true;
  if (status === 'past_due') {
    const from = pastDueGraceFrom(subscription);
    if (!Number.isFinite(from)) return false;
    return now <= from + PAST_DUE_GRACE_DAYS * 86_400_000;
  }
  return false;
}

/** When a past_due grace started (ms epoch): the stamped failure, else the period end. NaN when neither. */
function pastDueGraceFrom(subscription) {
  const since = subscription?.past_due_since ? Date.parse(subscription.past_due_since) : NaN;
  if (Number.isFinite(since)) return since;
  return subscription?.current_period_end ? Date.parse(subscription.current_period_end) : NaN;
}

/**
 * The `past_due_since` write that goes with a status (GET-698): stamped on the first failure and
 * kept through Stripe's retries, cleared once the subscription is anything else.
 */
export function pastDueSincePatch(status, now = new Date()) {
  return status === 'past_due'
    ? { patch: { past_due_since: now.toISOString() }, onlyIfNull: true }
    : { patch: { past_due_since: null }, onlyIfNull: false };
}

/**
 * MAY THIS WORKSPACE RUN A HISTORY BACKFILL? Live, and on a level (or comped). The trial reads
 * from today; its history is the paid one-off (GET-1087).
 */
export function planMayBackfill(subscription) {
  if (!planIsLive(subscription)) return false;
  if (subscription?.is_comp) return true;
  return resolvePlan(subscription).kind === 'level';
}

/** Why a workspace is not reading, for the message it gets. Null when it is. */
export function notLiveReason(subscription) {
  if (planIsLive(subscription)) return null;
  if (trialHasEnded(subscription)) return 'trial_ended';
  const status = subscription?.status;
  if (status === 'past_due') return 'payment_failed';
  if (status === 'canceled' || subscription?.cancel_at_period_end) return 'canceled';
  return 'free';
}

// ── What a checkout buys ────────────────────────────────────────────────────
//
// A checkout buys a LEVEL. The `size` helpers below are the shape the billing routes and the app
// already speak (id, name, credits, priceEnv): one entry per self-serve level. SHIM (GET-1445):
// GET-1447 rebuilds the Billing page on the levels directly.

/** One entry per self-serve level, cheapest first. */
export const CREDIT_SIZES = LEVELS.filter((l) => l.selfServe).map((l) => Object.freeze({
  id: l.id, name: l.name, conversations: l.includedConversations, credits: l.includedCredits, usageUsd: l.includedUsageUsd, priceUsd: l.priceUsd,
  priceEnv: l.stripePriceEnv, yearlyPriceEnv: null, team: true,
}));

/** The Stripe price a checkout bills for a level, or null when it is not on sale here. */
export function priceIdFor(size) {
  if (!size) return null;
  return stripePriceIdFor(size.id, process.env);
}

/**
 * What the app is told about a level (GET-1799): its name and conversations a month. No price,
 * no credits, no usage dollars.
 */
export const sizeForClient = (s) => ({ id: s.id, name: s.name, conversations: s.conversations ?? null });


/** The levels on sale here: the ones with a Stripe price configured. */
export function offeredSizes() {
  return CREDIT_SIZES.filter((s) => !!process.env[s.priceEnv]);
}

/** The level a checkout buys: named by level id (or, from an older app, by its credits). The smallest when none is named. */
export function sizeForPurchase(levelOrCredits) {
  const offered = offeredSizes();
  if (levelOrCredits === undefined || levelOrCredits === null || levelOrCredits === '') return offered[0] ?? null;
  const id = normalizeLevelPlanId(levelOrCredits);
  return offered.find((s) => s.id === id || s.credits === Number(levelOrCredits)) ?? null;
}

/**
 * The level that fits a month of conversations (GET-1799): the smallest self-serve level whose
 * allowance covers it (Team, up to 2,000), else Managed ('white_glove'), which is
 * set up with us. Read from the catalogue, not from what Stripe has configured here, so the advice
 * is the same everywhere.
 */
export function recommendedSize(monthlyConversations) {
  const need = Math.max(0, Number(monthlyConversations) || 0);
  return CREDIT_SIZES.find((s) => s.conversations != null && s.conversations >= need)?.id ?? 'white_glove';
}

/** The plan a subscription row is on, as the api works with it. */
export function getPlanFromSubscription(subscription) {
  return PLANS[resolvePlan(subscription).planId ?? NO_PLAN_ID];
}

/**
 * Every level has every feature. Callers still ask, so the answer lives in one place; an
 * open-source build has every feature (GET-1722).
 */
export function hasFeature(planId, feature) {
  const v = getPlan(planId).features?.[feature];
  return typeof v === 'boolean' ? v : false;
}

/** The team's workspace allowance: unlimited on every plan. */
export function effectiveWorkspaceLimit(plan) {
  return plan?.workspaceLimit ?? null;
}

/**
 * True when self-hosted mode is active. Bypasses all metering.
 * An open-source build (no src/hosted/, GET-754) is always self-hosted, whatever the env says.
 */
export function isSelfHosted() {
  return process.env.SELF_HOSTED === 'true' || !HAS_HOSTED;
}

/**
 * Start of the current billing period for a subscription.
 *
 * A period that is still running (current_period_end in the future — Stripe rewrites
 * both on every renewal) is the truth. A hand-assigned plan (Custom, comp) never gets a
 * renewal written, so its current_period_start is frozen at the day it was assigned:
 * reading it raw made "this month's" credits a running total since that day, and a
 * Custom team's 2,000/month allowance a lifetime cap (Root WS: counting from
 * 2026-04-19). Those roll the anchor forward month by month, so the allowance resets on
 * the same day each month. No period at all (Free) resets on the 1st.
 */
export function periodStartFor(subscription, now = new Date()) {
  const anchor = subscription?.current_period_start ? new Date(subscription.current_period_start) : null;
  if (!anchor || Number.isNaN(anchor.getTime())) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  }
  const end = subscription?.current_period_end ? new Date(subscription.current_period_end) : null;
  // A yearly plan's period is a year, but its credits are a month's (GET-1164): inside a period
  // longer than a month, roll from the anchor month by month like a frozen one.
  const yearLong = end && end.getTime() - anchor.getTime() > 32 * 86_400_000;
  if (end && end.getTime() > now.getTime() && !yearLong) return anchor;
  if (anchor.getTime() > now.getTime()) return anchor;
  // Whole months from the anchor to now, clamping the day for short months (Jan 31 → Feb 28).
  const plusMonths = (n) => {
    const y = anchor.getUTCFullYear();
    const m = anchor.getUTCMonth() + n;
    const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const d = new Date(anchor);
    d.setUTCFullYear(y, m, Math.min(anchor.getUTCDate(), lastDay));
    return d;
  };
  let n = (now.getUTCFullYear() - anchor.getUTCFullYear()) * 12 + (now.getUTCMonth() - anchor.getUTCMonth());
  while (n > 0 && plusMonths(n).getTime() > now.getTime()) n--;
  return plusMonths(Math.max(0, n));
}

/**
 * The op event_types that count toward the billed meter. Billing is RETRIEVAL
 * ONLY — the agent context pulls that deliver value: get_context, get_account,
 * query, attention. Every other op (writes/observations, scans, workspace
 * config, ingest) is still logged to workspace_system_log for visibility but is
 * NOT billed. Labels are the PATH_LABELS in middleware/opLogger.mjs.
 */
export const RETRIEVAL_EVENT_TYPES = ['v2.context', 'v2.account.get', 'v2.query', 'v2.attention'];

// The AI-credit meter (one credit per conversation read, the 120% band, backfill windows) and the
// enrichment count are gone (GET-1446). Work now spends two meters, read by lib/meters.mjs: usage in
// dollars at list price (our models) and data credits (providers), with requireUsage and
// requireDataCredits as the gates.
