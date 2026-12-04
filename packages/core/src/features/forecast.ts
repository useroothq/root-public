// The revenue forecast — Root Cloud's (GET-843). How much is likely to land in a period, the
// p10–p90 band around it, and the weekly snapshot that grades it later. The open-source build
// keeps the per-deal half this rolls up (services/forecast.ts: P(win) and timing, and the deal
// outlook in services/forecastRun.ts); the roll-up itself, the /v2/forecast route and the
// snapshot cron live only in the cloud folders.
//
// One implementation for three consumers (the /v2/forecast route, the weekly snapshot cron and
// the win-model fit job), so a snapshot never grades a forecast nobody was shown.

import type { SupabaseClient } from '@supabase/supabase-js';
import { PIPELINE_LADDER } from '../pipeline.js';
import {
  scoreDealsWithin, stageRatesBasis,
  type ConversionRate, type DealTiming, type ForecastDealInput, type ForecastModel, type StageRatesBasis,
} from '../services/forecast.js';
import { scoreOpenDeals, type WinModelInfo } from '../services/forecastRun.js';

const DAY = 86_400_000;

// ─── the roll-up: one period's expected revenue ──────────────────────────────

export interface ForecastDealOutput extends DealTiming {
  contribution: number;
}

export interface ForecastResult {
  expected: number;
  currency: string;
  dealCount: number;
  /** Deals excluded from the total because they carry no amount. */
  missingAmountCount: number;
  /** Total open value regardless of probability — the unweighted pipeline. */
  openPipeline: number;
  deals: ForecastDealOutput[];
  /** How much of this rests on priors rather than the workspace's own history (stageRatesBasis). */
  basis: StageRatesBasis;
  conversionRates: ConversionRate[];
  /** Simulated spread. `expected` is the mean of this, not a separate calculation. */
  bands: ForecastBands;
}

/**
 * Weigh every open deal for one period: contribution = amount × P(win) × P(closes in period).
 *
 * A deal with no amount is NOT counted as zero — it is reported separately in
 * `missingAmountCount`. Silently treating unknown as nothing is how a forecast ends up
 * confidently low, and "we don't know what this is worth" is a different statement from
 * "this is worth nothing". A deal whose timing cannot be judged contributes nothing, with a
 * caveat attached.
 */
export function forecastPipeline(
  deals: ForecastDealInput[],
  model: ForecastModel,
  opts: {
    horizonDays: number;
    currency?: string;
    intentHazard?: boolean;
    intentTable?: Record<string, number>;
  },
): ForecastResult {
  let expected = 0, openPipeline = 0, missingAmountCount = 0;
  const out: ForecastDealOutput[] = scoreDealsWithin(deals, model, opts).map((d) => {
    const { caveat: timingCaveat, ...rest } = d;
    let caveat = timingCaveat;
    if (d.amount == null) { missingAmountCount++; caveat = 'no amount on this account'; }
    const contribution = d.amount != null && d.pClose !== null ? d.amount * d.pWin * d.pClose : 0;
    if (d.amount != null) openPipeline += d.amount;
    expected += contribution;
    return { ...rest, contribution, ...(caveat ? { caveat } : {}) };
  });

  // Simulate from the SAME per-deal probabilities the total was built from, so the band and
  // the headline number can never disagree.
  const simInputs: SimulationDeal[] = [];
  for (const d of out) {
    if (d.amount == null || d.pClose === null) continue;
    simInputs.push({ amount: d.amount, probability: d.pWin * d.pClose });
  }
  const bands = simulateForecast(simInputs);

  return {
    expected: Math.round(expected),
    bands,
    currency: opts.currency ?? '$',
    dealCount: out.length,
    missingAmountCount,
    openPipeline: Math.round(openPipeline),
    // Biggest contributors first — the forecast is only useful if you can see what drives it.
    deals: out.sort((a, b) => b.contribution - a.contribution),
    basis: stageRatesBasis(model.rates),
    conversionRates: model.rates,
  };
}

// ─── Layer 2b: Monte Carlo — a range instead of a false point ────────────────

/**
 * Deterministic PRNG (mulberry32).
 *
 * Seeded on purpose. An unseeded simulation returns a slightly different forecast every
 * time it is called, which makes the number impossible to test, impossible to reproduce in
 * a bug report, and unnerving to a user who refreshes the page and watches it drift.
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return function () {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface SimulationDeal {
  amount: number;
  /** Combined P(win) × P(close in period). */
  probability: number;
}

export interface ForecastBands {
  p10: number;
  p50: number;
  p90: number;
  mean: number;
  iterations: number;
  /**
   * Largest single deal's share of the expected total. High concentration is why a band
   * matters: when one deal is most of the number, the outcome is closer to a coin flip
   * than to an average, and the "expected" value may be a total that can never occur.
   */
  concentration: number;
}

/**
 * Run the quarter many times and report the spread.
 *
 * WHY THIS EXISTS. Layer 1 returns a single expected value, and a single number implies a
 * precision that a dozen deals cannot support. Suppose the expectation is $180k and one deal
 * is $80k at even odds: roughly half the time it lands and you finish near $220k, half the
 * time it does not and you finish near $140k. You land on $180k almost never. The expected
 * value is the average of two outcomes, neither of which is the expected value.
 *
 * Simulating makes that visible. With four hundred deals the band tightens on its own; with
 * twelve it stays honestly wide.
 *
 * Each deal is one Bernoulli draw at its combined probability. Deals are treated as
 * INDEPENDENT, which is a real simplification — a budget freeze or a champion leaving hits
 * several at once, and correlated losses make the true downside fatter than this shows. The
 * band is therefore optimistic at the low end, not pessimistic.
 */
export function simulateForecast(
  deals: SimulationDeal[],
  opts: { iterations?: number; seed?: number } = {},
): ForecastBands {
  const iterations = Math.max(1, Math.min(opts.iterations ?? 10_000, 100_000));
  const priced = (deals || []).filter(d =>
    d && Number.isFinite(d.amount) && d.amount > 0 &&
    Number.isFinite(d.probability) && d.probability > 0);

  const mean = priced.reduce((s, d) => s + d.amount * d.probability, 0);
  if (!priced.length) {
    return { p10: 0, p50: 0, p90: 0, mean: 0, iterations, concentration: 0 };
  }

  const rand = mulberry32(opts.seed ?? 0x5EED);
  const totals = new Float64Array(iterations);
  for (let i = 0; i < iterations; i++) {
    let t = 0;
    for (const d of priced) if (rand() < d.probability) t += d.amount;
    totals[i] = t;
  }
  totals.sort();

  // Nearest-rank percentile. Exact interpolation is false precision on a simulation.
  const at = (q: number) => totals[Math.min(iterations - 1, Math.max(0, Math.floor(q * iterations)))];
  const topShare = mean > 0
    ? Math.max(...priced.map(d => d.amount * d.probability)) / mean
    : 0;

  return {
    p10: Math.round(at(0.10)),
    p50: Math.round(at(0.50)),
    p90: Math.round(at(0.90)),
    mean: Math.round(mean),
    iterations,
    concentration: Math.round(topShare * 100) / 100,
  };
}

// ─── the period ──────────────────────────────────────────────────────────────

/** Bump when the forecast's behaviour changes — stamped on every snapshot row. */
export const FORECAST_MODEL_VERSION = '3.0.0';

export interface ForecastPeriod {
  start: Date;
  end: Date;
  label: string;
}

// The period being forecast. Defaults to the rest of the current calendar month.
//
// Calendar, not fiscal: workspaces.fiscal_year_start_month does not exist yet, so
// pretending to honour a fiscal calendar would quietly give a Feb-start company the wrong
// quarter. Callers can always pass explicit dates.
export function resolvePeriod(
  body: { period_start?: string; period_end?: string; period?: string } = {},
  now: Date = new Date(),
): ForecastPeriod {
  if (body.period_start && body.period_end) {
    const start = new Date(body.period_start), end = new Date(body.period_end);
    if (Number.isFinite(start.getTime()) && Number.isFinite(end.getTime()) && end > start) {
      return { start, end, label: 'custom' };
    }
  }
  const kind = body.period === 'quarter' ? 'quarter' : 'month';
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const end = kind === 'quarter'
    ? new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3 + 3, 0, 23, 59, 59))
    : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0, 23, 59, 59));
  const start = kind === 'quarter'
    ? new Date(Date.UTC(now.getUTCFullYear(), Math.floor(now.getUTCMonth() / 3) * 3, 1))
    : monthStart;
  return { start, end, label: kind };
}

// ─── the run: layer 1 + 2 + 3 for one workspace ──────────────────────────────

export interface RunForecastOptions {
  period?: { period_start?: string; period_end?: string; period?: string };
  now?: number;
}

export type ForecastRunResult = ForecastResult & {
  period: { start: string; end: string; label: string; days_remaining: number; calendar: 'calendar' };
  intent_coverage: { with_band: number; accounts: number };
  timing_sample: Record<string, { total: number; wins: number }>;
  win_model: WinModelInfo;
  model_version: string;
  /** Open accounts left out as not a deal: a person with no company, a host that only sends mail (GET-1751). */
  left_out: { people: number; sending_hosts: number };
  /** Whether a CRM holds any deal here; without one every row is an account placed by its activity. */
  crm_deals: boolean;
};

export async function runForecast(
  supabase: SupabaseClient,
  workspaceId: string,
  opts: RunForecastOptions = {},
): Promise<ForecastRunResult> {
  const now = opts.now ?? Date.now();
  const nowDate = new Date(now);
  const period = resolvePeriod(opts.period ?? {}, nowDate);
  // Horizon is measured from TODAY, not the period start. A forecast made on the 20th for
  // "this month" is asking about the eleven days that are left, not about thirty.
  const horizonDays = Math.max(0, (period.end.getTime() - now) / DAY);

  const { asm, deals: scored, winModel, leftOut, crmDeals } = await scoreOpenDeals(supabase, workspaceId, { now });
  const deals = scored.map(d => ({
    entityId: d.entityId,
    name: d.name,
    amount: d.amount,
    stage: d.stage,
    daysInStage: d.daysInStage,
    amountBasis: d.amount != null ? 'crm' : 'none',
    intentBand: d.intentBand,
    pWin: d.pWin,
  }));

  const result = forecastPipeline(deals,
    { rates: asm.rates, winByStage: asm.winByStage, curvesByStage: asm.curvesByStage },
    { horizonDays },
  );

  return {
    period: {
      start: period.start.toISOString(),
      end: period.end.toISOString(),
      label: period.label,
      days_remaining: Math.round(horizonDays),
      calendar: 'calendar',
    },
    ...result,
    intent_coverage: {
      with_band: scored.filter(d => d.intentBand != null).length,
      accounts: scored.length,
    },
    timing_sample: Object.fromEntries(
      PIPELINE_LADDER.map(s => {
        const rows = asm.winRowsByStage[s] || [];
        return [s, { total: rows.length, wins: rows.filter(r => !r.censored).length }];
      }),
    ),
    win_model: winModel,
    model_version: FORECAST_MODEL_VERSION,
    left_out: leftOut,
    crm_deals: crmDeals,
  };
}

// ─── snapshots: the weekly materialisation ───────────────────────────────────

/** Cap stored per-deal detail so a 5k-account workspace does not write megabyte rows. */
const SNAPSHOT_DEAL_CAP = 200;

/**
 * Shape a forecast result into a snapshot row. Pure — testable without a database.
 * Deals are already sorted biggest-contributor-first by forecastPipeline; the cap keeps
 * the ones that explain the number.
 */
export function snapshotFromForecast(
  workspaceId: string,
  run: ForecastRunResult,
): Record<string, unknown> {
  return {
    workspace_id: workspaceId,
    period_start: run.period.start.slice(0, 10),
    period_end: run.period.end.slice(0, 10),
    model_version: run.model_version,
    basis: run.basis,
    expected: run.expected,
    p10: run.bands.p10,
    p50: run.bands.p50,
    p90: run.bands.p90,
    deal_count: run.dealCount,
    open_pipeline: run.openPipeline,
    deals: run.deals.slice(0, SNAPSHOT_DEAL_CAP).map(d => ({
      entityId: d.entityId,
      name: d.name ?? null,
      amount: d.amount,
      stage: d.stage,
      pWinBase: +d.pWinBase.toFixed(4),
      pWin: +d.pWin.toFixed(4),
      pClose: d.pClose === null ? null : +d.pClose.toFixed(4),
      contribution: Math.round(d.contribution),
      intentBand: d.intentBand ?? null,
    })),
  };
}

/**
 * Persist one snapshot row. Best-effort by design: a failed snapshot must never fail the
 * forecast (or the cron run) that produced it — but the failure is returned so the caller
 * can log it, because a silently missing week defeats the whole point of the history.
 */
export async function writeForecastSnapshot(
  supabase: SupabaseClient,
  workspaceId: string,
  run: ForecastRunResult,
): Promise<{ ok: boolean; error?: string }> {
  try {
    const { error } = await supabase.from('forecast_snapshots')
      .insert(snapshotFromForecast(workspaceId, run));
    return error ? { ok: false, error: error.message } : { ok: true };
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? String(e) };
  }
}
