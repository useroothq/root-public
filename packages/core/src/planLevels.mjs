// ONE PLAN, PRICED PER WORKSPACE, AT LEVELS (GET-1445, pricing of 2026-11-19).
//
// This file is the catalogue. The api (apps/api/src/lib/plans.mjs), the worker and the app
// (apps/frontend/src/config/plans.ts, through the `@plan-levels` alias) all read these numbers from
// here, so a level is changed in one place. It has no imports and touches no database: the browser
// bundles it as it is.
//
// Unlimited teammates on every level. What a customer sees is ONE number (GET-1795, pricing of
// 2026-12-05): `includedConversations`, the conversations Root reads a month. An email thread, a
// Slack thread, a call and a meeting each count 1; reads on the customer's own Claude or Codex
// subscription and the history backfill do not count.
//   includedUsageUsd  a HIDDEN safety ceiling on model work other than reading (workflows, brain
//                     research, signals). Never shown to a customer.
//   includedCredits   data credits for providers. Waits for enrichment; not shown either.
//
// Sold: Starter (level 1, $79) and Team (level 2, $199). Managed (White Glove) is set up with us.
// Levels 3 to 5 are no longer sold; they stay for workspaces already on them (comped teams: level 5).
//
// A workspace resolves to exactly one of: a level (level_1..level_5, white_glove, enterprise),
// the trial, or none (resolvePlan below).

/** @typedef {{ id: string, name: string, rank: number, priceUsd: number|null, includedConversations: number|null, includedUsageUsd: number|null, includedCredits: number|null, minimumMonths: number, stripePriceEnv: string|null, selfServe: boolean }} Level */

/** The levels, cheapest first. Managed (white_glove) is set up and run with us (3-month minimum). */
export const LEVELS = Object.freeze([
  { id: 'level_1', name: 'Starter', rank: 1, priceUsd: 79, includedConversations: 500, includedUsageUsd: 20, includedCredits: 3_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_1', selfServe: true },
  { id: 'level_2', name: 'Team', rank: 2, priceUsd: 199, includedConversations: 2_000, includedUsageUsd: 80, includedCredits: 4_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_2', selfServe: true },
  { id: 'level_3', name: 'Level 3', rank: 3, priceUsd: 279, includedConversations: 4_000, includedUsageUsd: 80, includedCredits: 8_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_3', selfServe: false },
  { id: 'level_4', name: 'Level 4', rank: 4, priceUsd: 529, includedConversations: 8_000, includedUsageUsd: 160, includedCredits: 16_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_4', selfServe: false },
  { id: 'level_5', name: 'Level 5', rank: 5, priceUsd: 999, includedConversations: 16_000, includedUsageUsd: 320, includedCredits: 32_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_5', selfServe: false },
  { id: 'white_glove', name: 'Managed', rank: 6, priceUsd: 3_000, includedConversations: null, includedUsageUsd: 500, includedCredits: 50_000, minimumMonths: 3, stripePriceEnv: 'STRIPE_PRICE_WHITE_GLOVE', selfServe: false },
].map(Object.freeze));

/** Enterprise: quoted per company (their own database, custom data sources). No meter we enforce. */
export const ENTERPRISE = Object.freeze({
  id: 'enterprise', name: 'Enterprise', rank: 7, priceUsd: null, includedConversations: null, includedUsageUsd: null, includedCredits: null, minimumMonths: 1, stripePriceEnv: null, selfServe: false,
});

/** The free trial: 7 days, Starter's conversations. No card, no Stripe subscription. */
export const TRIAL = Object.freeze({ id: 'trial', name: 'Trial', days: 7, conversations: 500, usageUsd: 10, credits: 1_000 });

/** Every plan id a subscription row may carry. */
export const LEVEL_IDS = Object.freeze(LEVELS.map((l) => l.id));
export const PLAN_IDS = Object.freeze([...LEVEL_IDS, ENTERPRISE.id, TRIAL.id]);

/** What a workspace with no plan resolves to. Not a plan id: nothing is written with it. */
export const NO_PLAN = 'none';

/** The level the old custom plans and comped teams moved to (decided 2026-11-19). */
export const TOP_LEVEL_ID = 'level_5';

/**
 * Every id we ever wrote to subscriptions.plan_id, pointed at the level it became. The migration
 * 2026_11_27_plan_levels.sql rewrites the rows the same way; this keeps a row that was not migrated
 * yet meaning the same thing. 'free' is not here on purpose: Free is gone, and a free row resolves
 * to none (the migration moves those rows onto a fresh trial).
 */
export const LEGACY_PLAN_IDS = Object.freeze({
  custom: TOP_LEVEL_ID, headless: TOP_LEVEL_ID, growth: TOP_LEVEL_ID, workspace: TOP_LEVEL_ID,
  team: TOP_LEVEL_ID, managed: TOP_LEVEL_ID,
  api: 'level_1', starter: 'level_1', pro: 'level_1', scale: 'level_1', solo: 'level_1',
});

const BY_ID = new Map([...LEVELS, ENTERPRISE].map((l) => [l.id, l]));
const DEAD = new Set(['canceled', 'incomplete_expired', 'unpaid']);

/** A plan id as written today, from any id ever written. Null when it names no plan (free, junk). */
export function normalizePlanId(input) {
  const s = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (PLAN_IDS.includes(s)) return s;
  return LEGACY_PLAN_IDS[s] ?? null;
}

/** The catalogue entry for a level id (white_glove and enterprise included), or null. */
export function levelById(id) {
  return BY_ID.get(normalizePlanId(id) ?? '') ?? null;
}

/** What to call a plan in front of a customer. */
export function planDisplayName(id) {
  const n = normalizePlanId(id);
  if (n === TRIAL.id) return TRIAL.name;
  return BY_ID.get(n ?? '')?.name ?? 'No plan';
}

/** The next self-serve level above this one, or null at the top (past it: White Glove, Enterprise). */
export function nextLevel(id) {
  const cur = levelById(id);
  const rank = cur ? cur.rank : 0;
  return LEVELS.find((l) => l.selfServe && l.rank > rank) ?? null;
}

/**
 * A no-card trial row: status trialing, an end date, no Stripe subscription, not a comp. The same
 * rule as isNoCardTrial (services/trialGate.mjs), which the worker and the CLI gate also ask.
 */
export function isTrialRow(sub) {
  return !!sub && sub.status === 'trialing' && !sub.stripe_subscription_id && !sub.is_comp && !!sub.trial_ends_at;
}

/**
 * Which plan a subscription row is on. Always one of three kinds:
 *   { kind: 'level', planId, level }            a level, White Glove or Enterprise
 *   { kind: 'trial', planId: 'trial', level: TRIAL, endsAt, ended }
 *   { kind: 'none',  planId: null, level: null } no row, a dead row, Free, or an unknown id
 * Liveness past this (a failed card inside its grace) is the api's to decide (planIsLive).
 * A comped team is on level 5, unless it was put on a level by its current id.
 */
export function resolvePlan(sub, now = Date.now()) {
  const none = { kind: 'none', planId: null, level: null };
  if (!sub) return none;
  if (isTrialRow(sub) || (normalizePlanId(sub.plan_id) === TRIAL.id && !sub.is_comp && !sub.stripe_subscription_id)) {
    const end = Date.parse(sub.trial_ends_at ?? '');
    return { kind: 'trial', planId: TRIAL.id, level: TRIAL, endsAt: sub.trial_ends_at ?? null, ended: !Number.isFinite(end) || now >= end };
  }
  const id = normalizePlanId(sub.plan_id ?? sub.plan_name);
  if (sub.is_comp) {
    // A comp written on a level id today (by hand, adminPlan) keeps it; every older comp is level 5.
    const raw = String(sub.plan_id ?? '').trim().toLowerCase();
    const level = BY_ID.get(raw) ?? BY_ID.get(TOP_LEVEL_ID);
    return { kind: 'level', planId: level.id, level };
  }
  // A canceled plan keeps its level for its 7 more days (GET-1455; the same rule as
  // services/trialGate.mjs inCancelGrace, written out here because this file has no imports).
  const graceEnds = sub.status === 'canceled' ? Date.parse(sub.current_period_end ?? '') + 7 * 86_400_000 : NaN;
  if (DEAD.has(sub.status) && !(Number.isFinite(graceEnds) && now < graceEnds)) return none;
  const level = BY_ID.get(id ?? '');
  return level ? { kind: 'level', planId: level.id, level } : none;
}

/**
 * What a resolved plan includes each month: { conversations, usageUsd, credits }, null = no limit
 * (Enterprise; Managed's conversations are set per customer, so none we enforce).
 */
export function allowanceOf(resolved) {
  if (!resolved || resolved.kind === 'none') return { conversations: 0, usageUsd: 0, credits: 0 };
  if (resolved.kind === 'trial') return { conversations: TRIAL.conversations, usageUsd: TRIAL.usageUsd, credits: TRIAL.credits };
  return {
    conversations: resolved.level.includedConversations ?? null,
    usageUsd: resolved.level.includedUsageUsd ?? null,
    credits: resolved.level.includedCredits ?? null,
  };
}

const envOf = (env) => env ?? globalThis.process?.env ?? {};

/** The Stripe price a level bills on, or null when it is not configured here (or has none). */
export function stripePriceIdFor(id, env) {
  const level = levelById(id);
  if (!level?.stripePriceEnv) return null;
  return envOf(env)[level.stripePriceEnv] || null;
}

/** The level a Stripe price id bills, or null when it is not one of the level prices. */
export function levelIdFromPriceId(priceId, env) {
  if (!priceId) return null;
  const e = envOf(env);
  return LEVELS.find((l) => l.stripePriceEnv && e[l.stripePriceEnv] === priceId)?.id ?? null;
}
