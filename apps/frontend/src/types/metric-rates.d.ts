// Types for packages/core/src/metrics/rates.mjs (GET-1660), the semantic layer's rate maths the app
// imports through the `@metric-rates` alias (vite.config.ts). The api reads the same file from @useroothq/core.
declare module '@metric-rates' {
  export interface MetricSettings { no_decision_counts_as_loss: boolean; quiet_after_days: number }
  export const METRIC_SETTINGS_DEFAULTS: Readonly<MetricSettings>;
  export function metricSettings(raw: unknown): MetricSettings;
  export function pct1(num: number, den: number): number | null;
  export interface Rate { value_pct: number | null; share: number | null; won: number; lost: number; denominator: number; definition: string }
  export function winRate(counts?: { won?: number; lost?: number; no_decision?: number }, settings?: Partial<MetricSettings> | null): Rate & { no_decision: number };
  export function winRateDecided(counts?: { won?: number; lost?: number }): Rate;
  export function outcomeCounts(deals?: { outcome?: string }[]): { won: number; lost: number; no_decision: number };
  export function winRateOf(deals: { outcome?: string }[], settings?: Partial<MetricSettings> | null): Rate & { no_decision: number };
  export function createdToWon(v?: { won_usd?: number; created_usd?: number }): { value_pct: number | null; definition: string };
  export function customerRetention(v?: { customers?: number; churned?: number }): { value_pct: number | null; share: number | null; customers: number; churned: number; definition: string };
  export function wonRevenueShare(v?: { part_usd?: number; total_usd?: number }): { value_pct: number | null; share: number | null; part_usd: number; total_usd: number; definition: string };
}
