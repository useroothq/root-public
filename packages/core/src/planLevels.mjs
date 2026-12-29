// THE PLANS: FREE, TEAM, MANAGED (GET-1864, decided 2026-12-09).
//
// This file is the catalogue. The api (apps/api/src/lib/plans.mjs), the worker and the app
// (apps/frontend/src/config/plans.ts, through the `@plan-levels` alias) all read these numbers from
// here, so a plan is changed in one place. It has no imports and touches no database: the browser
// bundles it as it is.
//
//   Free     $0. The GTM Brain, the GTM audit and the roadmap, done in the user's own agent, and
//            continued access to them. Every workspace that is not on Team is on Free: it is a plan,
//            never a lockout.
//   Team     $149 a month. Adds Inbox, Companies, People, the data model and connections (CRM,
//            email, calls, synced and read by Root). TEAM_FEATURES below.
//   Managed  white_glove: set up and run with us, quoted.
//
// Every signup gets a 14-day Team trial automatically (TRIAL), counted from signup. When it ends the
// workspace is on Free: nothing is blocked or deleted, the Team surfaces and Root's paid syncing stop.
//
// Unlimited teammates on every plan. What a customer sees is ONE number (GET-1795):
// `includedConversations`, the conversations Root reads a month.
//   includedUsageUsd  a HIDDEN safety ceiling on model work other than reading. Never shown.
//   includedCredits   data credits for providers. Not shown either.
//
// level_1..level_5 (Starter, the 2026-11 Team at $199, levels 3 to 5) are no longer sold; they stay
// for workspaces already on them (comped teams: level 5).
//
// A workspace resolves to exactly one of: a level (team, level_1..level_5, white_glove, enterprise),
// the trial, or Free (resolvePlan below).

/** @typedef {{ id: string, name: string, rank: number, priceUsd: number|null, includedConversations: number|null, includedUsageUsd: number|null, includedCredits: number|null, minimumMonths: number, stripePriceEnv: string|null, selfServe: boolean }} Level */

/** The paid levels, cheapest first. Team is the one sold; Managed (white_glove) is set up with us (3-month minimum). */
export const LEVELS = Object.freeze([
  { id: 'level_1', name: 'Starter', rank: 1, priceUsd: 79, includedConversations: 500, includedUsageUsd: 20, includedCredits: 3_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_1', selfServe: false },
  // GET-1864: Team at $149. Its allowance is the 2026-11 Team's until the meter is decided.
  { id: 'team', name: 'Team', rank: 2, priceUsd: 149, includedConversations: 2_000, includedUsageUsd: 80, includedCredits: 4_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_TEAM', selfServe: true },
  { id: 'level_2', name: 'Team (2026-11)', rank: 2, priceUsd: 199, includedConversations: 2_000, includedUsageUsd: 80, includedCredits: 4_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_2', selfServe: false },
  { id: 'level_3', name: 'Level 3', rank: 3, priceUsd: 279, includedConversations: 4_000, includedUsageUsd: 80, includedCredits: 8_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_3', selfServe: false },
  { id: 'level_4', name: 'Level 4', rank: 4, priceUsd: 529, includedConversations: 8_000, includedUsageUsd: 160, includedCredits: 16_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_4', selfServe: false },
  { id: 'level_5', name: 'Level 5', rank: 5, priceUsd: 999, includedConversations: 16_000, includedUsageUsd: 320, includedCredits: 32_000, minimumMonths: 1, stripePriceEnv: 'STRIPE_PRICE_LEVEL_5', selfServe: false },
  { id: 'white_glove', name: 'Managed', rank: 6, priceUsd: 3_000, includedConversations: null, includedUsageUsd: 500, includedCredits: 50_000, minimumMonths: 3, stripePriceEnv: 'STRIPE_PRICE_WHITE_GLOVE', selfServe: false },
].map(Object.freeze));

/** Enterprise: quoted per company (their own database, custom data sources). No meter we enforce. */
export const ENTERPRISE = Object.freeze({
  id: 'enterprise', name: 'Enterprise', rank: 7, priceUsd: null, includedConversations: null, includedUsageUsd: null, includedCredits: null, minimumMonths: 1, stripePriceEnv: null, selfServe: false,
});

/** Free: the GTM Brain, the audit and the roadmap. No paid processing, so no allowance. */
export const FREE = Object.freeze({
  id: 'free', name: 'Free', rank: 0, priceUsd: 0, includedConversations: 0, includedUsageUsd: 0, includedCredits: 0, minimumMonths: 0, stripePriceEnv: null, selfServe: false,
});

/**
 * The Team trial every signup gets (GET-1869): 14 days from signup, everything in Team, no card, no
 * Stripe subscription. One per team: its end date is set once and never moved. The meter stays small
 * (conversations, a hidden usage ceiling and credits) until the Team meter is decided.
 */
export const TRIAL = Object.freeze({ id: 'trial', name: 'Team trial', days: 14, conversations: 500, usageUsd: 10, credits: 1_000 });

/**
 * What Team adds to Free (GET-1864). Free has the GTM Brain, the audit and the roadmap; these are
 * Team's, the trial's and every paid level's. The api, MCP, CLI, worker and app ask planIncludes.
 */
export const TEAM_FEATURES = Object.freeze(['inbox', 'companies', 'people', 'data_model', 'connections']);

/** What to call a Team feature in front of a customer. */
export const TEAM_FEATURE_NAMES = Object.freeze({
  inbox: 'Inbox', companies: 'Companies', people: 'People', data_model: 'The data model', connections: 'Connecting your CRM, email and calls',
});

/** Every plan id a subscription row may carry. */
export const LEVEL_IDS = Object.freeze(LEVELS.map((l) => l.id));
export const PLAN_IDS = Object.freeze([FREE.id, ...LEVEL_IDS, ENTERPRISE.id, TRIAL.id]);

/** Kept for old callers: a workspace with no plan is on Free now. */
export const NO_PLAN = FREE.id;

/** The level the old custom plans and comped teams moved to (decided 2026-11-19). */
export const TOP_LEVEL_ID = 'level_5';

/**
 * Every id we ever wrote to subscriptions.plan_id, pointed at the level it became. The migration
 * 2026_11_27_plan_levels.sql rewrote the rows the same way. 'team' was the oldest custom plan's id
 * (level 5); no row has carried it since that migration, and it is Team ($149) again (GET-1864).
 */
export const LEGACY_PLAN_IDS = Object.freeze({
  custom: TOP_LEVEL_ID, headless: TOP_LEVEL_ID, growth: TOP_LEVEL_ID, workspace: TOP_LEVEL_ID,
  managed: TOP_LEVEL_ID,
  api: 'level_1', starter: 'level_1', pro: 'level_1', scale: 'level_1', solo: 'level_1',
});

const BY_ID = new Map([...LEVELS, ENTERPRISE].map((l) => [l.id, l]));
const FREE_PLAN = Object.freeze({ kind: 'free', planId: FREE.id, level: FREE });
const DEAD = new Set(['canceled', 'incomplete_expired', 'unpaid']);

/** A plan id as written today, from any id ever written ('free' included). Null for junk. */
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
  return BY_ID.get(n ?? '')?.name ?? FREE.name;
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
 *   { kind: 'level', planId, level }            Team, a legacy level, White Glove or Enterprise
 *   { kind: 'trial', planId: 'trial', level: TRIAL, endsAt, ended: false }   the running Team trial
 *   { kind: 'free',  planId: 'free', level: FREE, trialEndsAt? }  everything else: no row, a Free row,
 *       an ended trial (trialEndsAt says when), a plan past its end, an unknown id
 * Liveness past this (a failed card inside its grace) is the api's to decide (planIsLive).
 * A comped team is on level 5, unless it was put on a level by its current id.
 */
export function resolvePlan(sub, now = Date.now()) {
  if (!sub) return FREE_PLAN;
  if (isTrialRow(sub) || (normalizePlanId(sub.plan_id) === TRIAL.id && !sub.is_comp && !sub.stripe_subscription_id)) {
    const end = Date.parse(sub.trial_ends_at ?? '');
    const ended = !Number.isFinite(end) || now >= end;
    // An ended trial is Free (GET-1869), never a lockout.
    if (ended) return { ...FREE_PLAN, trialEndsAt: sub.trial_ends_at ?? null };
    return { kind: 'trial', planId: TRIAL.id, level: TRIAL, endsAt: sub.trial_ends_at ?? null, ended: false };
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
  if (DEAD.has(sub.status) && !(Number.isFinite(graceEnds) && now < graceEnds)) return FREE_PLAN;
  const level = BY_ID.get(id ?? '');
  return level ? { kind: 'level', planId: level.id, level } : FREE_PLAN;
}

/** Does this resolved plan include a Team feature (TEAM_FEATURES)? Free does not; everything else does. */
export function planIncludes(resolved, feature) {
  if (!TEAM_FEATURES.includes(feature)) return true;
  return !!resolved && resolved.kind !== 'free';
}

/**
 * What a resolved plan includes each month: { conversations, usageUsd, credits }, null = no limit
 * (Enterprise; Managed's conversations are set per customer, so none we enforce).
 */
export function allowanceOf(resolved) {
  if (!resolved || resolved.kind === 'free' || resolved.kind === 'none') return { conversations: 0, usageUsd: 0, credits: 0 };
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
