/**
 * Root plans in the app: ONE PLAN, PRICED PER WORKSPACE, AT LEVELS (GET-1445).
 *
 * The catalogue is packages/core/src/planLevels.mjs, imported here through the `@plan-levels`
 * alias (vite.config.ts; types in src/types/plan-levels.d.ts). The api reads the same file, so a
 * level is changed in one place.
 *
 * Every level has the whole product and unlimited teammates. There is no feature gate by plan:
 * `hasFeature` is true everywhere, and a self-hosted server hides only what needs Cloud
 * (SELF_HOST_BLOCKED, the mirror of CLOUD_ONLY_FEATURES in apps/api/src/lib/access.mjs).
 *
 * Prices are not public: nothing here, and nothing that reads it, prints a level's price.
 */
import {
  LEVELS, ENTERPRISE, TRIAL, normalizePlanId as normalizeLevelId, planDisplayName, levelById,
  type PlanId as LevelPlanId,
} from "@plan-levels";

export { LEVELS, ENTERPRISE, TRIAL };

/** A level, the trial, or 'none' (no plan). */
export type PlanId = LevelPlanId | "none";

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
  linkedinEngagement: boolean;
  publicSignalExtraction: boolean;
  foundations: boolean;
  adoption: boolean;
  insights: boolean;
  leadLists: boolean;
  crmSync: boolean;
  tasks: boolean;
  automations: boolean;
  knowledge: boolean;
  revboxes: boolean;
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
  kind: "level" | "trial" | "none";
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
  linkedinEngagement: true, publicSignalExtraction: true, foundations: true, adoption: true,
  insights: true, leadLists: true, crmSync: true, tasks: true, automations: true, knowledge: true,
  revboxes: true, inAppAgent: true, skills: true, workflows: true, ownPostgres: true, slack: true,
  slackReading: true, supportTier: "priority",
};

/** The integrations a plan feature would gate, by provider name (GATED_INTEGRATIONS in plans.mjs). */
export const GATED_INTEGRATIONS: Record<string, keyof PlanFeatures> = { slack: "slack", slack_personal: "slackReading" };

/**
 * Hidden on self-host in the UI: what needs Cloud. Mirrors CLOUD_ONLY_FEATURES in
 * apps/api/src/lib/access.mjs. A deployment boundary, not a price.
 */
export const SELF_HOST_BLOCKED: (keyof PlanFeatures)[] = [
  "inAppAgent",
  "tasks",
  "skills",
  "workflows",
  "slack",
  "slackReading",
  "revboxes",
];

/** Kept for usePlan's self-host rule (on for self-host whatever the plan says). */
export const SELF_HOST_EXTRA: (keyof PlanFeatures)[] = ["adoption", "insights"];

/** A plan id as written today, from any id ever written. 'none' when it names no plan. */
export function normalizePlanId(input: unknown): PlanId {
  const id = input && typeof input === "object" && "id" in input ? (input as { id?: unknown }).id : input;
  return (normalizeLevelId(id) ?? "none") as PlanId;
}

export function getPlan(planId: unknown): Plan {
  const id = normalizePlanId(planId);
  if (id === "trial") {
    return { id, kind: "trial", name: TRIAL.name, usageUsdPerMonth: TRIAL.usageUsd, creditsPerMonth: TRIAL.credits, memberLimit: null, workspaceLimit: null, features: EVERYTHING };
  }
  const level = levelById(id);
  if (!level) {
    return { id: "none", kind: "none", name: "No plan", usageUsdPerMonth: 0, creditsPerMonth: 0, memberLimit: null, workspaceLimit: null, features: EVERYTHING };
  }
  return { id: level.id, kind: "level", name: level.name, usageUsdPerMonth: level.includedUsageUsd, creditsPerMonth: level.includedCredits, memberLimit: null, workspaceLimit: null, features: EVERYTHING };
}

/** What to call this plan in front of a customer: "Level 3", "Trial", "No plan". */
export function planName(planOrId: unknown): string {
  return planDisplayName(normalizePlanId(planOrId));
}

/** Every plan has every feature. Kept so callers ask in one place. */
export function hasFeature(_planId: unknown, feature: keyof PlanFeatures): boolean {
  return EVERYTHING[feature] === true;
}
