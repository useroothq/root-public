// Types for packages/core/src/planLevels.mjs (GET-1445), the level catalogue the app imports through
// the `@plan-levels` alias (vite.config.ts, tsconfig). The api and worker read the same file from @useroothq/core.
declare module '@plan-levels' {
  export type LevelId = 'level_1' | 'team' | 'level_2' | 'level_3' | 'level_4' | 'level_5' | 'white_glove';
  export type PlanId = 'free' | LevelId | 'enterprise' | 'trial';
  /** What Team adds to Free (GET-1864). */
  export type TeamFeature = 'inbox' | 'companies' | 'people' | 'data_model' | 'connections';

  export interface Level {
    readonly id: LevelId | 'enterprise' | 'free';
    readonly name: string;
    readonly rank: number;
    /** Monthly price. Not shown to customers until prices go public. null = quoted. */
    readonly priceUsd: number | null;
    /** Dollars of model usage included each month. null = no limit we enforce. */
    readonly includedUsageUsd: number | null;
    /** Data credits included each month. null = no limit we enforce. */
    readonly includedCredits: number | null;
    /** Conversations read a month, the one meter a customer sees (GET-1795). null = no limit. */
    readonly includedConversations: number | null;
    readonly minimumMonths: number;
    /** The env var holding this level's Stripe price id. */
    readonly stripePriceEnv: string | null;
    /** Bought by the customer on their own (Starter and Team since GET-1795), not set up with us. */
    readonly selfServe: boolean;
  }

  export interface Trial {
    readonly id: 'trial';
    readonly name: string;
    readonly days: number;
    readonly conversations: number;
    readonly usageUsd: number;
    readonly credits: number;
  }

  export type ResolvedPlan =
    | { kind: 'level'; planId: LevelId | 'enterprise'; level: Level }
    | { kind: 'trial'; planId: 'trial'; level: Trial; endsAt: string | null; ended: boolean }
    | { kind: 'free'; planId: 'free'; level: Level; trialEndsAt?: string | null };

  export const LEVELS: readonly Level[];
  export const ENTERPRISE: Level;
  export const FREE: Level;
  export const TEAM_FEATURES: readonly TeamFeature[];
  export const TEAM_FEATURE_NAMES: Readonly<Record<TeamFeature, string>>;
  export const TRIAL: Trial;
  export const LEVEL_IDS: readonly LevelId[];
  export const PLAN_IDS: readonly PlanId[];
  export const NO_PLAN: 'free';
  export const TOP_LEVEL_ID: 'level_5';
  export const LEGACY_PLAN_IDS: Readonly<Record<string, LevelId>>;

  export function normalizePlanId(input: unknown): PlanId | null;
  export function levelById(id: unknown): Level | null;
  export function planDisplayName(id: unknown): string;
  export function nextLevel(id: unknown): Level | null;
  export function isTrialRow(sub: unknown): boolean;
  export function resolvePlan(sub: unknown, now?: number): ResolvedPlan;
  export function planIncludes(resolved: ResolvedPlan | null | undefined, feature: string): boolean;
  export function allowanceOf(resolved: ResolvedPlan | null | undefined): { conversations: number | null; usageUsd: number | null; credits: number | null };
  export function stripePriceIdFor(id: unknown, env?: Record<string, string | undefined>): string | null;
  export function levelIdFromPriceId(priceId: unknown, env?: Record<string, string | undefined>): LevelId | null;
}
