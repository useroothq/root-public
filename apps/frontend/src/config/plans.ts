/**
 * Root plans in the app: Free, Team and Managed (GET-1864, GET-1869), on the level catalogue (GET-1445).
 *
 * The catalogue is packages/core/src/planLevels.mjs, imported here through the `@plan-levels`
 * alias (vite.config.ts; types in src/types/plan-levels.d.ts). The api reads the same file, so a
 * level is changed in one place.
 *
 * Free has the GTM Brain, the audit and the roadmap. Team (the 14-day trial, Team, every paid level)
 * adds TEAM_FEATURES: the Inbox, Companies, People, the data model and connections. `includesTeam`
 * asks that; `hasFeature` (the older flags) stays true everywhere. Self-host has everything (GET-1722).
 *
 * Prices are not public: nothing here, and nothing that reads it, prints a level's price.
 */
import {
  LEVELS, ENTERPRISE, FREE, TRIAL, TEAM_FEATURES, TEAM_FEATURE_NAMES, normalizePlanId as normalizeLevelId, planDisplayName, levelById,
  type PlanId as LevelPlanId, type TeamFeature,
} from "@plan-levels";

export { LEVELS, ENTERPRISE, FREE, TRIAL, TEAM_FEATURES, TEAM_FEATURE_NAMES };
export type { TeamFeature };

/** Free, a level, or the trial. */
export type PlanId = LevelPlanId;

export interface PlanFeatures {
  activities: boolean;
  accounts: boolean;
  dashboards: boolean;
  icp: boolean;
  graph: boolean;
  integrations: boolean;
  install: boolean;
  webhooks: boolean;
  contextualization: boolean;
  icpScoring: boolean;
  forecasting: boolean;
  publicSignalExtraction: boolean;
  foundations: boolean;
  adoption: boolean;
  insights: boolean;
  crmSync: boolean;
  tasks: boolean;
  automations: boolean;
  knowledge: boolean;
  inAppAgent: boolean;
  skills: boolean;
  workflows: boolean;
  ownPostgres: boolean;
  slack: boolean;
  slackReading: boolean;
  supportTier: "community" | "email" | "priority";
}

export interface Plan {
  id: PlanId;
  kind: "level" | "trial" | "free";
  name: string;
  /** Model usage included each month, in dollars. null = no limit (Enterprise). */
  usageUsdPerMonth: number | null;
  /** Data credits included each month. null = no limit (Enterprise). */
  creditsPerMonth: number | null;
  /** Unlimited teammates and workspaces on every plan. */
  memberLimit: null;
  workspaceLimit: null;
  features: PlanFeatures;
}

/** Every plan has the whole product. */
const EVERYTHING: PlanFeatures = {
  activities: true, accounts: true, dashboards: true, icp: true, graph: true, integrations: true,
  install: true, webhooks: true, contextualization: true, icpScoring: true, forecasting: true,
  publicSignalExtraction: true, foundations: true, adoption: true,
  insights: true, crmSync: true, tasks: true, automations: true, knowledge: true,
  inAppAgent: true, skills: true, workflows: true, ownPostgres: true, slack: true,
  slackReading: true, supportTier: "priority",
};

/** The integrations a plan feature would gate, by provider name (GATED_INTEGRATIONS in plans.mjs). */
export const GATED_INTEGRATIONS: Record<string, keyof PlanFeatures> = { slack: "slack", slack_personal: "slackReading" };


/** A plan id as written today, from any id ever written. 'free' when it names no paid plan. */
export function normalizePlanId(input: unknown): PlanId {
  const id = input && typeof input === "object" && "id" in input ? (input as { id?: unknown }).id : input;
  return (normalizeLevelId(id) ?? "free") as PlanId;
}

/** Does this plan include Team's features (TEAM_FEATURES)? Everything but Free does. */
export function includesTeam(planId: unknown): boolean {
  return normalizePlanId(planId) !== "free";
}

export function getPlan(planId: unknown): Plan {
  const id = normalizePlanId(planId);
  if (id === "trial") {
    return { id, kind: "trial", name: TRIAL.name, usageUsdPerMonth: TRIAL.usageUsd, creditsPerMonth: TRIAL.credits, memberLimit: null, workspaceLimit: null, features: EVERYTHING };
  }
  const level = levelById(id);
  if (!level || id === "free") {
    return { id: "free", kind: "free", name: FREE.name, usageUsdPerMonth: 0, creditsPerMonth: 0, memberLimit: null, workspaceLimit: null, features: EVERYTHING };
  }
  return { id: level.id, kind: "level", name: level.name, usageUsdPerMonth: level.includedUsageUsd, creditsPerMonth: level.includedCredits, memberLimit: null, workspaceLimit: null, features: EVERYTHING };
}

/** What to call this plan in front of a customer: "Team", "Team trial", "Free". */
export function planName(planOrId: unknown): string {
  return planDisplayName(normalizePlanId(planOrId));
}

/** Every plan has every feature. Kept so callers ask in one place. */
export function hasFeature(_planId: unknown, feature: keyof PlanFeatures): boolean {
  return EVERYTHING[feature] === true;
}
