// The semantic layer (GET-1660): one definition for every number Root reports.
//
// ── Why this exists ──
//
// The same number was counted in several places, and the copies drifted. Win rate was four
// numbers: won over every closed deal on the win/loss page, won over won-plus-lost in the
// win/loss report, rounded to a whole percent in one, a tenth in another, a fraction in a third.
// For one quarter of the same deals, one screen said 30% and another 50%.
//
// ── The two halves ──
//
//  1. The MATHS lives here, in code. Each measure is one entry with one definition, and the ones
//     that are pure arithmetic have one function. A model never does the arithmetic and a report
//     never writes its own copy. `scripts/check-metric-defs.mjs` fails CI on a copy.
//  2. A workspace's CHOICES live in the Brain, in brain/METRICS.md (its front matter). They reach
//     this file as `settings`, read through `metricSettings` (or `loadMetricSettings` from the
//     database), so an unknown or missing key falls back to the default and the defaults keep
//     today's numbers. A member suggests a change to that file and an admin accepts it, like any
//     other brain file, so nobody redefines the team's numbers on their own.
//
// ── Rules every measure holds to ──
//
//  - It has a definition, with the workspace's settings filled in, that travels next to the value,
//    so whatever shows the number can say what it means.
//  - Nothing to count is null, never 0. "No closed deals" is not "a 0% win rate".
//  - Percentages carry one decimal.
//
// ── Kinds ──
//
//  - `measure`: a number over deals or activity (win rate, deals closed, touches). Some are computed
//    here (`compute` names the function); the window measures that read the database are computed
//    by the report that serves them (`served_by`), against the definition held here.
//  - `field`: a per-account value a portfolio or account record carries (health, days quiet). The
//    definition is the contract; the value is computed where the record is built.

import { PLAN_DEFINITION } from '../services/dealPlan.mjs';
import { METRIC_SETTINGS_DEFAULTS, metricSettings, pct1, quietDeals, QUIET_DEAL_DEFINITION, WIN_RATE_DEFINITION, WIN_RATE_DECIDED_DEFINITION, CREATED_TO_WON_DEFINITION, WON_REVENUE_SHARE_DEFINITION, CUSTOMER_RETENTION_DEFINITION } from './rates.mjs';
// The bars the main loss reason uses (GET-1837), read from where they are applied.
import { NEAR_CLOSE_DAYS, QUIET_DAYS as LOSS_QUIET_DAYS } from '../services/lossReason.mjs';
// Closing this month from the evidence (GET-1853): the read's own definitions, kept beside its rules.
import { LIKELY_THIS_MONTH_DEFINITION, WAITING_ON_DEFINITION } from '../services/likelyThisMonth.mjs';
// The period's target and sales capacity (GET-1930).
import { LEARNED_COVERAGE_DEFINITION } from './coverageHistory.mjs';
import { STAGE_CONVERSION_DEFINITION, PIPELINE_CREATED_DEFINITION } from './funnel.mjs';
import { TARGETS_BRAIN_PATH } from './targets.mjs';
import { RAMPED_REPS_DEFINITION, SALES_CAPACITY_DEFINITION, CAPACITY_COVERAGE_DEFINITION, CAPACITY_GAP_DEFINITION } from './capacity.mjs';
// Where wins came from (GET-1857).
import { WINS_BY_SOURCE_DEFINITION } from '../services/dealSource.mjs';

// The rate maths and the settings live in ./rates.mjs (no imports, so the app can load it too).
export { stageConversion, pipelineCreated, STAGE_CONVERSION_MIN_DEALS, STAGE_CONVERSION_DEFINITION, PIPELINE_CREATED_DEFINITION } from './funnel.mjs';
export { learnCoverage, pastPeriods, LEARN_MIN_PERIODS, LEARN_MAX_PERIODS, LEARN_MAX_MONTHS, LEARNED_COVERAGE_DEFINITION } from './coverageHistory.mjs';
export { TARGETS_BRAIN_PATH, targetsFromText, targetFor, periodBounds, resolveTargetPeriod, loadTargets, targetsBrainTemplate, parseAmount } from './targets.mjs';
export { CAPACITY_BRAIN_PATH, CAPACITY_STALE_DAYS, capacityFromText, loadCapacity, capacityBrainTemplate, salesCapacity, RAMPED_REPS_DEFINITION, SALES_CAPACITY_DEFINITION, CAPACITY_COVERAGE_DEFINITION, CAPACITY_GAP_DEFINITION } from './capacity.mjs';
export { METRIC_SETTINGS_DEFAULTS, metricSettings, pct1, daysQuiet, isQuietDeal, quietDeals, QUIET_DEAL_DEFINITION, winRate, winRateDecided, outcomeCounts, winRateOf, createdToWon, wonRevenueShare, customerRetention, monthsBefore, MONTHS_WINDOW_DEFINITION } from './rates.mjs';

// The stage vocabulary the `stage` field's definition names. Handed in by core's index (pipeline.ts)
// when core loads, not imported: this file is plain JS that tests load from src/, where a .ts module
// is not there to import.
let STAGES = null;
/** Give the registry the pipeline's stage names (core's index does this once, at load). */
export function useStageVocabulary(ladder, terminal) { STAGES = { ladder: [...ladder], terminal: [...terminal] }; }

/** Where a workspace's settings live in the Brain. */
export const METRICS_BRAIN_PATH = 'brain/METRICS.md';

const DAY = 86_400_000;
const money = (d) => { const v = Number(d?.value_usd ?? d?.amount); return Number.isFinite(v) && v > 0 ? v : null; };
const medianOf = (xs) => {
  const s = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!s.length) return null;
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

const WINDOW_REPORT = 'GET /v2/report/metric';
const PORTFOLIO = 'the portfolio read (buildPortfolio)';
const OUTLOOK_THIS_MONTH = 'GET /v2/accounts/outlook (this_month), find { kind: "outlook" }';

/** The registry. A new number Root reports is a new entry here, never a new helper elsewhere. */
export const METRICS = Object.freeze({
  // ── Outcomes ──
  win_rate: {
    kind: 'measure', label: 'Win rate', unit: 'pct', compute: 'winRate',
    definition: WIN_RATE_DEFINITION,
  },
  win_rate_decided: {
    kind: 'measure', label: 'Win rate (decided deals)', unit: 'pct', compute: 'winRateDecided',
    definition: WIN_RATE_DECIDED_DEFINITION,
  },
  stage_conversion: {
    kind: 'measure', label: 'Stage conversion', unit: 'pct', compute: 'stageConversion',
    definition: STAGE_CONVERSION_DEFINITION,
  },
  pipeline_created: {
    kind: 'measure', label: 'Pipeline created', unit: 'usd', compute: 'pipelineCreated',
    definition: PIPELINE_CREATED_DEFINITION,
  },
  created_to_won: {
    kind: 'measure', label: 'Created to won', unit: 'pct', compute: 'createdToWon',
    definition: CREATED_TO_WON_DEFINITION,
  },
  won_revenue_share: {
    kind: 'measure', label: 'Share of won revenue', unit: 'pct', compute: 'wonRevenueShare',
    definition: WON_REVENUE_SHARE_DEFINITION,
  },
  customer_retention: {
    kind: 'measure', label: 'Customer retention', unit: 'pct', compute: 'customerRetention',
    definition: CUSTOMER_RETENTION_DEFINITION,
  },
  avg_deal_size: {
    kind: 'measure', label: 'Average won deal size', unit: 'usd', compute: 'avgDealSize',
    definition: () => 'The mean value of the deals won in the window, over the won deals that carry a value. Deals with no amount in the CRM are left out, and the count of those that had one is returned beside it.',
  },
  pipeline_value: {
    kind: 'measure', label: 'Open pipeline value', unit: 'usd', compute: 'pipelineValue',
    definition: () => 'The summed value of the deals still open right now. Won, lost and no-decision deals are outcomes, not pipeline. Deals with no amount are counted in `deals` but add nothing to the value. A snapshot, so it has no window.',
  },
  quiet_deals: {
    kind: 'measure', label: 'Quiet deals', unit: 'count', compute: 'quietDeals',
    definition: QUIET_DEAL_DEFINITION,
  },
  days_to_close: {
    kind: 'measure', label: 'Days to close', unit: 'days', compute: 'daysToClose',
    definition: () => 'The median number of days from a deal opening to its close, over the deals that closed in the window with both dates recorded. Read won and lost apart: a fast loss is not a fast sale.',
  },

  // ── Pipeline against the target (GET-1930): one call, pipelineCoverage, gives all four ──
  remaining_target: {
    kind: 'measure', label: 'Remaining target', unit: 'usd', compute: 'pipelineCoverage',
    definition: () => `The period's new business target, from ${TARGETS_BRAIN_PATH}, minus what has already been won in the period, never below 0. No target set means no number: the team is asked for one, it is never guessed from an earlier period.`,
  },
  required_pipeline: {
    kind: 'measure', label: 'Required pipeline', unit: 'usd', compute: 'pipelineCoverage',
    definition: (s) => `The open pipeline needed to close the remaining target. When the CRM history covers enough past periods: remaining target × the coverage this team has needed (historical_coverage). Otherwise: remaining target ÷ the win rate, the headline one over the last 12 months (${WIN_RATE_DEFINITION(s).charAt(0).toLowerCase()}${WIN_RATE_DEFINITION(s).slice(1)})`,
  },
  pipeline_coverage: {
    kind: 'measure', label: 'Pipeline coverage', unit: 'ratio', compute: 'pipelineCoverage',
    definition: () => 'Open pipeline that can close in the period (open deals with a close date from today to the period end) ÷ the remaining target, to one decimal. It is judged against the coverage this team needs, learned from its own past periods when the history allows, else 1 ÷ its win rate, never a fixed rule of thumb. Deals past their close date and deals with no amount are left out and counted beside it.',
  },
  pipeline_gap: {
    kind: 'measure', label: 'Pipeline gap', unit: 'usd', compute: 'pipelineCoverage',
    definition: () => 'Required pipeline minus the open pipeline that can close in the period, never below 0: how much more pipeline the team needs to reach the target.',
  },
  historical_coverage: {
    kind: 'measure', label: 'Coverage needed (learned)', unit: 'ratio', compute: 'learnCoverage',
    definition: () => LEARNED_COVERAGE_DEFINITION('quarter'),
  },
  in_period_conversion: {
    kind: 'measure', label: 'Starting pipeline won in the period', unit: 'pct', compute: 'learnCoverage',
    definition: () => 'Of the pipeline open on the first day of a past period with a close date inside it (the close date as it stood that day), the share won inside that period, pooled over the periods read. The rest slipped or was lost, and both are shown.',
  },

  // ── Sales capacity (GET-1930): one call, salesCapacity, gives all four ──
  ramped_reps: {
    kind: 'measure', label: 'Ramped rep equivalents', unit: 'count', compute: 'salesCapacity',
    definition: RAMPED_REPS_DEFINITION,
  },
  sales_capacity: {
    kind: 'measure', label: 'Sales capacity', unit: 'usd', compute: 'salesCapacity',
    definition: SALES_CAPACITY_DEFINITION,
  },
  capacity_coverage: {
    kind: 'measure', label: 'Capacity coverage', unit: 'pct', compute: 'salesCapacity',
    definition: CAPACITY_COVERAGE_DEFINITION,
  },
  capacity_gap: {
    kind: 'measure', label: 'Capacity gap', unit: 'usd', compute: 'salesCapacity',
    definition: CAPACITY_GAP_DEFINITION,
  },

  // ── The forecast call (GET-1750) ──
  // The agent places each commit deal by its evidence (signer named, dated next step, close date
  // holds, paper process started); the money is added up here, never by the agent.
  commit_evidenced: {
    kind: 'measure', label: 'Commit, fully evidenced', unit: 'money', compute: 'commitSplit',
    definition: () => 'The summed amount of the commit deals the agent found fully evidenced (signer named, a dated next step, the close date holds, the paper process started), in the forecast\'s currency. Deals with no amount are counted in `deals` but add nothing.',
  },
  commit_worth_questioning: {
    kind: 'measure', label: 'Commit, worth questioning', unit: 'money', compute: 'commitSplit',
    definition: () => 'The summed amount of the commit deals missing one or more pieces of that evidence, in the forecast\'s currency. Deals with no amount are counted in `deals` but add nothing.',
  },
  commit_evidenced_share: {
    kind: 'measure', label: 'Evidenced share of commit', unit: 'pct', compute: 'commitSplit',
    definition: () => 'Commit fully evidenced as a share of all commit (evidenced plus worth questioning), by amount, to one decimal. Null when neither group carries an amount.',
  },
  // Counted the same way by the audit's PIPE-08 and crm_coverage's close_dates_slipped (GET-1782).
  close_date_moves: {
    kind: 'measure', label: 'Close date moves', unit: 'count', compute: 'closeDateMoves',
    definition: () => 'How many times a deal\'s close date moved: a change of calendar day between consecutive entries of its close-date history, in the order they changed. The first value is not a move, a sync writing the same date again is not one, and several changes on one day count as one (the last value that day). A deal "slipped" when it moved twice or more.',
  },
  forecast_changes: {
    kind: 'measure', label: 'Forecast changes since a date', unit: 'count', served_by: 'GET /v2/report/forecast',
    definition: () => 'The deals that changed since the date, among those closing in the period then or now: new (opened since), pushed (close date moved later), pulled in (moved earlier), amount changed, won, lost, and closed with no decision (never counted as lost). Each with its count and summed amount. Read from the CRM\'s dated history, or from the snapshot your agent sent at or before the date.',
  },

  // ── Closing this month (GET-1853): per open deal, judged from the evidence, not the CRM close date ──
  likely_this_month: { kind: 'field', label: 'Likely this month', unit: 'band', served_by: OUTLOOK_THIS_MONTH,
    definition: LIKELY_THIS_MONTH_DEFINITION },
  waiting_on: { kind: 'field', label: 'Waiting on', unit: 'text', served_by: OUTLOOK_THIS_MONTH,
    definition: WAITING_ON_DEFINITION },

  // ── Why we lose, and what customers complain about (GET-1837) ──
  primary_loss_reasons: {
    kind: 'measure', label: 'Main reason each deal was lost', unit: 'count', served_by: 'GET /v2/report/win_loss',
    definition: () => `One reason per deal that did not close, so the counts add up to that total: what the buyer stated within ${NEAR_CLOSE_DAYS} days of the close or in decision words (a competitor chosen, the budget cut, timing, staying with what they have, the champion left, security), the most decided and most recent first; else no decision when the conversation stopped ${LOSS_QUIET_DAYS} days or more before the close; else the strongest earlier mention, marked background; else no reason on record. The CRM's stated reason sits beside it as agrees or contradicts, and never decides it. Kept on each deal as the fact deal.primary_reason (reason_kind, competitor, quote, source_ref, crm_agrees), so it can be grouped in SQL too.`,
  },
  losses_by_competitor: {
    kind: 'measure', label: 'Losses by competitor', unit: 'count', served_by: 'GET /v2/report/win_loss',
    definition: () => 'Deals that did not close whose main reason was a named competitor, by name, beside the number of lost and won deals where that competitor was only mentioned and the mentions its Brain file counts. A competitor named on a deal is not one we lost to.',
  },
  wins_by_source: {
    kind: 'measure', label: 'Wins by source', unit: 'count', served_by: 'GET /v2/report/win_loss (wins_by_source)',
    definition: WINS_BY_SOURCE_DEFINITION,
  },
  complaint_accounts: {
    kind: 'measure', label: 'Customers per complaint', unit: 'count', served_by: 'GET /v2/report/complaints',
    definition: () => 'For each complaint theme, the number of DISTINCT accounts that raised it in the window, this calendar quarter by default. A complaint is what an existing customer finds slow, broken, missing or annoying: a fact tagged friction or bug, or a pain, risk signal, objection or blocker from an account that is a customer (a won deal, a customer stage or lifecycle), or a customer requirement whose words say something broke. Our own side\'s words never count. Facts are grouped by their theme (facts that say the same thing) where they have one, else by their Pulse topic. Two people at one customer count once; a customer that raised several themes counts in each, so themes never add up to the total.',
  },

  // ── Window measures (counted by the metric report against these definitions) ──
  touches: {
    kind: 'measure', label: 'Touches', unit: 'count', served_by: WINDOW_REPORT,
    definition: () => 'Recorded emails, messages, calls and meetings with an account, ours or theirs. Opens, post engagement, enrichment runs and campaign enrolments are signals rather than touches and are not counted.',
  },
  stage_moves: {
    kind: 'measure', label: 'Stage moves', unit: 'count', served_by: WINDOW_REPORT,
    definition: () => 'Accounts or deals entering a stage during the window. A re-sync that writes the same stage again is not a move.',
  },
  pipeline_by_stage: {
    kind: 'measure', label: 'Pipeline by stage', unit: 'count', served_by: WINDOW_REPORT,
    definition: () => 'Where the OPEN pipeline sits right now, by current stage. Closed, lost and disqualified are outcomes, not stages, and are left out. A snapshot, so it has no window.',
  },
  deals_closed: {
    kind: 'measure', label: 'Deals closed', unit: 'count', served_by: WINDOW_REPORT,
    definition: () => 'Deals that reached an outcome during the window: won, lost, or closed with no decision.',
  },
  new_accounts: {
    kind: 'measure', label: 'New accounts', unit: 'count', served_by: WINDOW_REPORT,
    definition: () => 'People and companies Root saw for the first time during the window. A backfill or an import shows as a spike on the day it ran.',
  },
  tasks_created: {
    kind: 'measure', label: 'Tasks created', unit: 'count', served_by: WINDOW_REPORT,
    definition: () => 'Commitments Root extracted from calls and email during the window and filed as tasks — ours ("we will send the deck") and theirs. Dated by when the promise was made, not when it was read.',
  },
  signals_raised: {
    kind: 'measure', label: 'Signals raised', unit: 'count', served_by: WINDOW_REPORT,
    definition: () => 'Intel Root raised from conversations during the window that a CRM field cannot hold: objections, competitors named, risk signals, expansion asks, staff changes. Dated by when it was said.',
  },

  // ── Themes (GET-1840): facts that say the same thing, counted as one ──
  theme_facts: {
    kind: 'measure', label: 'Facts in a theme', unit: 'count', served_by: 'GET /v2/pulse?themes=<category> (themeCounts)',
    definition: () => 'Current facts filed in the theme and said during the window, that the reader may see, whatever kind of fact said it (a pain, an objection, a requirement, ...); by_category splits them by the kind, and a category filter counts only that kind. A fact replaced by a newer one no longer counts. Dated by when it was said.',
  },
  theme_accounts: {
    kind: 'measure', label: 'Accounts in a theme', unit: 'count', served_by: 'GET /v2/pulse?themes=<category> (themeCounts)',
    definition: () => 'Distinct accounts behind the facts in a theme during the window: a person counts as the company they work at, a person with no company as themselves.',
  },

  // ── Account fields (the portfolio and the account record carry these) ──
  health: { kind: 'field', label: 'Deal health', unit: 'score', served_by: PORTFOLIO,
    definition: () => 'contextual deal-health 0-100 (won>=90, healthy 70-89, needs_attention 40-69, at_risk<40)' },
  icp: { kind: 'field', label: 'ICP fit', unit: 'score', served_by: PORTFOLIO,
    definition: () => 'ICP fit 0-100, learned from won deals' },
  // Both lists are interpolated, never typed out: this string is what the model treats as the
  // definition of the field, so a hand-copied stage here would quietly start lying the moment core
  // renames one.
  stage: { kind: 'field', label: 'Stage', unit: 'stage', served_by: PORTFOLIO,
    definition: () => STAGES
      ? `furthest pipeline stage across the account contacts (${STAGES.ladder.join(' > ')}); a terminal (${STAGES.terminal.join(', ')}) only shows when no contact is still on the ladder`
      : 'furthest pipeline stage across the account contacts; a terminal stage only shows when no contact is still on the ladder' },
  days_quiet: { kind: 'field', label: 'Days quiet', unit: 'days', served_by: PORTFOLIO,
    definition: () => 'days since last activity (high = going cold); for a deal with no activity at all, days since it opened' },
  // GET-1852: a quiet deal with a plan is paused on purpose, not forgotten.
  plan: { kind: 'field', label: 'Plan', unit: 'date', served_by: 'GET /v2/deals (plan, on each open deal)',
    definition: PLAN_DEFINITION },
  flags: { kind: 'field', label: 'Flags', unit: 'list', served_by: PORTFOLIO,
    definition: () => 'open re-engagement flags: fit_cold, buying_signal, went_dark, objection_resolved' },
  open_objections: { kind: 'field', label: 'Open objections', unit: 'count', served_by: PORTFOLIO,
    definition: () => 'count of unresolved objections' },
  open_risks: { kind: 'field', label: 'Open risks', unit: 'count', served_by: PORTFOLIO,
    definition: () => 'live churn risks the customer raised on a call, within their 120-day window; the CS half of attention, absent from deal health' },
  departures: { kind: 'field', label: 'Departures', unit: 'count', served_by: PORTFOLIO,
    definition: () => 'people who LEFT this account in the last 120 days — the classic churn signal, since the person who chose us is gone' },
  commitments_owed: { kind: 'field', label: 'Commitments owed', unit: 'count', served_by: PORTFOLIO,
    definition: () => 'open promises WE made to them and have not kept; extracted from calls and closed automatically when the record shows they were kept' },
  commitments_overdue: { kind: 'field', label: 'Commitments overdue', unit: 'count', served_by: PORTFOLIO,
    definition: () => 'of those, the ones past their stated due date — the most actionable thing on this row' },
  commitments_repeated: { kind: 'field', label: 'Commitments repeated', unit: 'count', served_by: PORTFOLIO,
    definition: () => 'distinct promises made to them MORE THAN ONCE across calls, counted over every commitment whether open or closed; one thing promised three times counts once, and a promise closed then made again still counts' },
  competitors: { kind: 'field', label: 'Competitors', unit: 'list', served_by: PORTFOLIO,
    definition: () => 'live/incumbent competitors in play (fired past vendors excluded)' },
  engagement_trend: { kind: 'field', label: 'Engagement trend', unit: 'band', served_by: PORTFOLIO,
    definition: () => 'rising|steady|cooling|cold — activity in the last 30d vs the prior 30d' },
  multi_threading: { kind: 'field', label: 'Multi-threading', unit: 'ratio', served_by: PORTFOLIO,
    definition: () => 'people who took part in a conversation in 45 days (meeting, call, or wrote to us) / people on the account; product users and people only identified are counted apart; single_threaded = one or none in conversation (a risk)' },
  response_time_days: { kind: 'field', label: 'Response time', unit: 'days', served_by: PORTFOLIO,
    definition: () => 'median days the buyer takes to reply to our outreach (lower = warmer)' },
});

/** The definition of a measure with the workspace's settings filled in, or null for an unknown one. */
export function describeMetric(key, settings) {
  const m = METRICS[key];
  return m ? m.definition(metricSettings(settings)) : null;
}

/** { key: definition } for the given keys, settings filled in: what a payload carries as its glossary. */
export function definitionsFor(keys, settings) {
  const s = metricSettings(settings);
  return Object.fromEntries(keys.filter(k => METRICS[k]).map(k => [k, METRICS[k].definition(s)]));
}

/** The whole registry as data: every number Root reports, what it means for this workspace, and where it is served. */
export function metricCatalog(settings) {
  const s = metricSettings(settings);
  return Object.entries(METRICS).map(([key, m]) => ({
    key, kind: m.kind, label: m.label, unit: m.unit, definition: m.definition(s),
    ...(m.compute ? { computed_by: m.compute } : {}), ...(m.served_by ? { served_by: m.served_by } : {}),
  }));
}

// ── The computed measures ───────────────────────────────────────────────────

/** Average won deal size from deal rows (`outcome`, `value_usd` or `amount`). */
export function avgDealSize(deals = []) {
  const vals = (deals ?? []).filter(d => d?.outcome === 'won').map(money).filter(v => v != null);
  return { value_usd: vals.length ? Math.round(vals.reduce((a, v) => a + v, 0) / vals.length) : null, deals_with_value: vals.length, definition: METRICS.avg_deal_size.definition() };
}

/** Open pipeline value from deal rows: a row is open unless its `outcome` is won, lost or no_decision. */
export function pipelineValue(deals = []) {
  const open = (deals ?? []).filter(d => !['won', 'lost', 'no_decision'].includes(d?.outcome));
  const vals = open.map(money).filter(v => v != null);
  return { value_usd: vals.length ? vals.reduce((a, v) => a + v, 0) : null, deals: open.length, deals_with_value: vals.length, definition: METRICS.pipeline_value.definition() };
}

/**
 * The commit split (GET-1750): each group's summed amount, its deal count, and the evidenced share of
 * commit. `groups`: { evidenced: [{ id, amount }], worth_questioning: [{ id, amount }] }.
 */
export function commitSplit(groups = {}) {
  const group = (rows) => {
    const vals = (rows ?? []).map(r => Number(r?.amount)).filter(v => r0(v));
    return { total: vals.length ? vals.reduce((a, v) => a + v, 0) : null, deals: (rows ?? []).length, deals_with_amount: vals.length };
  };
  const evidenced = group(groups.evidenced);
  const worth = group(groups.worth_questioning);
  const any = evidenced.total != null || worth.total != null;
  const commitTotal = any ? (evidenced.total ?? 0) + (worth.total ?? 0) : null;
  return {
    evidenced, worth_questioning: worth, commit_total: commitTotal,
    evidenced_share_pct: commitTotal ? pct1(evidenced.total ?? 0, commitTotal) : null,
    definition: [METRICS.commit_evidenced, METRICS.commit_worth_questioning, METRICS.commit_evidenced_share].map(m => m.definition()).join(' '),
  };
}
const r0 = (v) => Number.isFinite(v) && v > 0;

/** A date as its calendar day (YYYY-MM-DD, UTC), from ISO or epoch milliseconds (HubSpot). Null when unreadable. */
function calendarDay(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const ms = /^\d{10,13}$/.test(s) ? Number(s) * (s.length === 10 ? 1000 : 1) : Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

/** Twice or more is a slipped close date, for the audit and crm_coverage alike. */
export const CLOSE_DATE_SLIPPED_MIN_MOVES = 2;

/**
 * How many times one deal's close date moved (`close_date_moves`). Pure. rows: [{ close_date, changed_at }],
 * any order. `since` (ms or ISO): only moves that happened at or after it count; the value before it is still
 * read, so the first move inside the window is not missed.
 */
export function closeDateMoves(rows = [], { since = null } = {}) {
  const at = (v) => (v == null || v === '' ? NaN : Date.parse(v));
  const from = since == null ? -Infinity : (typeof since === 'number' ? since : Date.parse(since));
  const sorted = [...rows].filter(r => Number.isFinite(at(r.changed_at))).sort((a, b) => at(a.changed_at) - at(b.changed_at))
    .map(r => ({ day: calendarDay(r.close_date), at: at(r.changed_at), on: new Date(at(r.changed_at)).toISOString().slice(0, 10) })).filter(e => e.day);
  // Several edits on one day are one move: keep the last value each day held (a rep fixing a typo, or an
  // import writing three values in one sitting, did not push the deal three times).
  const entries = [];
  for (const e of sorted) {
    if (entries.length && entries[entries.length - 1].on === e.on) entries[entries.length - 1] = { ...e, at: entries[entries.length - 1].at };
    else entries.push(e);
  }
  let moves = 0;
  for (let i = 1; i < entries.length; i++) if (entries[i].day !== entries[i - 1].day && entries[i].at >= from) moves++;
  return { moves, first: entries[0]?.day ?? null, last: entries[entries.length - 1]?.day ?? null, definition: METRICS.close_date_moves.definition() };
}

/** Days from `opened_at` to `closed_at` for one deal, or NaN when either is missing or out of order. */
export function dealDaysOpen(d) {
  const o = Date.parse(d?.opened_at ?? ''), c = Date.parse(d?.closed_at ?? '');
  return Number.isFinite(o) && Number.isFinite(c) && c >= o ? (c - o) / DAY : NaN;
}

/** Median days to close over deal rows, rounded to a whole day; null when no deal has both dates. */
export function daysToClose(deals = []) {
  const days = (deals ?? []).map(dealDaysOpen).filter(Number.isFinite);
  const m = medianOf(days);
  return { value_days: m == null ? null : Math.round(m), deals: days.length, definition: METRICS.days_to_close.definition() };
}

/** Below this many closed deals the win rate, and everything divided by it, is called unstable. */
export const COVERAGE_MIN_CLOSED_DEALS = 20;

/**
 * Pipeline against the period's target (GET-1930): remaining target, required pipeline, coverage and the
 * gap, all from one place. Pure.
 *   target_usd          the period's target (targetFor(loadTargets(...)).target_usd), or null when none is set
 *   won_usd             won in the period so far
 *   open_in_period_usd  open deals that can still close in the period (close date from today to the period end)
 *   win_rate            the headline win rate object, winRate(counts, settings), never a bare number
 *   learned             learnCoverage(...) over the CRM's past periods. When its status is 'learned', the
 *                       coverage needed comes from it; otherwise from the win rate.
 */
export function pipelineCoverage({ target_usd = null, won_usd = 0, open_in_period_usd = 0, win_rate = null, learned = null } = {}) {
  const target = Number(target_usd);
  const open = Math.max(Number(open_in_period_usd) || 0, 0);
  const share = win_rate?.share ?? null;
  const closed = win_rate?.denominator ?? 0;
  // Which setting the win rate was counted with: its definition says, word for word.
  const ndLoss = win_rate?.definition !== WIN_RATE_DEFINITION(metricSettings({ no_decision_counts_as_loss: false }));
  const win_rate_used = { key: 'win_rate', value_pct: win_rate?.value_pct ?? null, closed_deals: closed, no_decision_counts_as_loss: ndLoss, definition: win_rate?.definition ?? null };
  const definition = ['remaining_target', 'required_pipeline', 'pipeline_coverage', 'pipeline_gap']
    .map(k => METRICS[k].definition(metricSettings({ no_decision_counts_as_loss: ndLoss }))).join(' ');
  const fromHistory = learned?.status === 'learned' && learned.ratio > 0;
  const learned_coverage = learned ? {
    status: learned.status, kind: learned.kind, periods_used: learned.periods_used, periods_needed: learned.periods_needed,
    needed_coverage_x: learned.needed_coverage_x, range_x: learned.range_x, conversion_pct: learned.conversion_pct,
    slipped_pct: learned.slipped_pct, lost_pct: learned.lost_pct, created_in_period_share_pct: learned.created_in_period_share_pct,
    periods: learned.periods, definition: learned.definition,
  } : null;
  const caveats = [];
  if (fromHistory) caveats.push(...(learned.caveats ?? []));
  else if (learned?.status === 'too_little_history') caveats.push(`The CRM history covers ${learned.periods_used} usable past ${learned.kind}${learned.periods_used === 1 ? '' : 's'}, fewer than the ${learned.periods_needed} needed to learn this team's coverage, so the win rate is used instead. It does not count deals that slip.`);
  else if (learned?.status === 'no_wins') caveats.push(`The CRM history covers ${learned.periods_used} past ${learned.kind}${learned.periods_used === 1 ? '' : 's'} with starting pipeline, but none closed won, so coverage cannot be learned from history and the win rate is used instead.`);
  if (!fromHistory && closed > 0 && closed < COVERAGE_MIN_CLOSED_DEALS) caveats.push(`The win rate rests on ${closed} closed deals, so it is unstable: one more win or loss moves the required pipeline a lot. Read it as a range, not a number.`);
  if (!fromHistory && !ndLoss) caveats.push('Deals that closed with no decision are left out of the win rate here (the Metrics setting), which makes the win rate higher and the required pipeline lower than counting them would.');
  const base = { open_pipeline_usd: Math.round(open), basis: fromHistory ? 'history' : 'win_rate', learned_coverage, win_rate_used, caveats, definition: fromHistory ? `${definition} ${learned.definition}` : definition };

  if (!Number.isFinite(target) || target <= 0) {
    return { status: 'no_target', remaining_target_usd: null, required_pipeline_usd: null, coverage_x: null, needed_coverage_x: null, pipeline_gap_usd: null, ...base,
      ask: `No target is set for this period. Ask the team what new business it needs to close, then save it in ${TARGETS_BRAIN_PATH} (an admin accepts it). Never assume one from an earlier period.` };
  }
  const remaining = Math.max(Math.round(target - (Number(won_usd) || 0)), 0);
  if (remaining === 0) {
    return { status: 'target_hit', remaining_target_usd: 0, required_pipeline_usd: 0, coverage_x: null, needed_coverage_x: null, pipeline_gap_usd: 0, ...base };
  }
  const round1 = (x) => Math.round(x * 10) / 10;
  const coverage_x = round1(open / remaining);
  if (fromHistory) {
    const required = Math.round(remaining * learned.ratio);
    return { status: 'ok', remaining_target_usd: remaining, required_pipeline_usd: required, coverage_x, needed_coverage_x: learned.needed_coverage_x,
      pipeline_gap_usd: Math.max(required - Math.round(open), 0), ...base };
  }
  if (share == null) {
    return { status: 'no_win_rate', remaining_target_usd: remaining, required_pipeline_usd: null, coverage_x, needed_coverage_x: null, pipeline_gap_usd: null, ...base,
      caveats: [...caveats, 'No deal has closed yet, so there is no win rate to say how much pipeline is enough. Coverage is shown on its own.'] };
  }
  if (share <= 0) {
    return { status: 'no_win_rate', remaining_target_usd: remaining, required_pipeline_usd: null, coverage_x, needed_coverage_x: null, pipeline_gap_usd: null, ...base,
      caveats: [...caveats, `The win rate is 0% across ${closed} closed deal${closed === 1 ? '' : 's'}, so required pipeline cannot be estimated from win rate. Coverage is shown on its own.`] };
  }
  const required = Math.round(remaining / share);
  return { status: 'ok', remaining_target_usd: remaining, required_pipeline_usd: required, coverage_x, needed_coverage_x: round1(1 / share),
    pipeline_gap_usd: Math.max(required - Math.round(open), 0), ...base };
}

// ── Reading the settings from the Brain ─────────────────────────────────────

// Front matter, the same shape brain/markdown.mjs parseFile reads (kept local: the brain imports a
// lot, and every report reads this).
const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const scalar = (v) => {
  const t = String(v ?? '').trim().replace(/\s+#.*$/, '');
  if (t === 'true' || t === 'false') return t === 'true';
  if (/^-?\d+(\.\d+)?$/.test(t)) return Number(t);
  return t.replace(/^["']|["']$/g, '');
};

const isArchivedFrontMatter = (text) => {
  const m = FM.exec(String(text ?? '').replace(/^\uFEFF/, ''));
  return Boolean(m && /^status:\s*['"]?archived['"]?\s*(?:#.*)?$/mi.test(m[1]));
};

/** The settings in a brain/METRICS.md text's front matter, cleaned. Pure. */
export function metricSettingsFromText(text) {
  const m = FM.exec(String(text ?? '').replace(/^\uFEFF/, ''));
  if (!m) return metricSettings(null);
  if (/^status:\s*['"]?archived['"]?\s*(?:#.*)?$/mi.test(m[1])) return metricSettings(null);
  const raw = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_]+):\s*(.*)$/.exec(line);
    if (kv) raw[kv[1]] = scalar(kv[2]);
  }
  return metricSettings(raw);
}

/**
 * A workspace's settings, read from brain/METRICS.md. Never throws: a missing file, a missing table
 * or a bad read all give the defaults, because a report must never fail over a settings file.
 */
export async function loadMetricSettings(db, workspaceId) {
  try {
    const r = await db.from('workspace_context_files').select('body')
      .eq('workspace_id', workspaceId).eq('path', METRICS_BRAIN_PATH).limit(1).maybeSingle();
    return metricSettingsFromText(r?.data?.body);
  } catch {
    return metricSettings(null);
  }
}

/** Whether a Brain file exists in this workspace (GET-1937: keeps workspace_context_files reads in core). */
export async function hasBrainFile(db, workspaceId, path) {
  try {
    const r = await db.from('workspace_context_files').select('id, body')
      .eq('workspace_id', workspaceId).eq('path', path).limit(1).maybeSingle();
    return Boolean(r?.data && !isArchivedFrontMatter(r.data.body));
  } catch {
    return false;
  }
}

/**
 * Workspace-scoped close-date observation history for a list of deal ids (GET-1937: keeps observations
 * reads in core). Paginated in chunks of 1000 per batch of 150 deal ids.
 */
export async function loadDealCloseDateObservations(db, workspaceId, dealIds) {
  const ids = [...new Set((dealIds ?? []).filter(Boolean))];
  if (!ids.length) return [];
  const out = [];
  for (let i = 0; i < ids.length; i += 150) {
    const batch = ids.slice(i, i + 150);
    for (let from = 0; ; from += 1000) {
      const q = db.from('observations')
        .select('id, entity_id, value, observed_at')
        .eq('workspace_id', workspaceId)
        .eq('property', 'close_date')
        .in('entity_id', batch)
        .order('observed_at', { ascending: true })
        .order('id', { ascending: true });
      const { data, error } = typeof q.range === 'function' ? await q.range(from, from + 999) : await q;
      if (error) throw new Error(error.message ?? String(error));
      const rows = data ?? [];
      out.push(...rows);
      if (rows.length < 1000 || typeof q.range !== 'function') break;
    }
  }
  return out;
}

/** Workspace-scoped deal_outcomes opened at or after fromIso, optionally filtered by focusCountry (GET-1937). */
export async function loadOpenedDealOutcomes(db, workspaceId, { fromIso, focusCountry = null } = {}) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    let q = db.from('deal_outcomes')
      .select('entity_id, deal_id, outcome_key, outcome, opened_at, closed_at, value_usd, country')
      .eq('workspace_id', workspaceId)
      .gte('opened_at', fromIso);
    if (focusCountry) q = q.or(`country.eq.${focusCountry},country.is.null`);
    q = q.order('opened_at', { ascending: true })
      .order('entity_id', { ascending: true })
      .order('outcome_key', { ascending: true })
      .order('closed_at', { ascending: true });
    const { data, error } = typeof q.range === 'function' ? await q.range(from, from + 999) : await q;
    if (error) throw new Error(error.message ?? String(error));
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < 1000 || typeof q.range !== 'function') break;
  }
  return out;
}

/** Workspace-scoped normalized country map from entity_list_rows for deals and accounts (GET-1937). */
export async function loadEntityCountryMap(db, workspaceId) {
  const map = new Map();
  for (let from = 0; ; from += 1000) {
    const q = db.from('entity_list_rows')
      .select('entity_id, country')
      .eq('workspace_id', workspaceId)
      .in('kind', ['deal', 'account'])
      .order('entity_id', { ascending: true });
    const { data, error } = typeof q.range === 'function' ? await q.range(from, from + 999) : await q;
    if (error) throw new Error(error.message ?? String(error));
    const rows = data ?? [];
    for (const r of rows) if (r.country) map.set(r.entity_id, r.country);
    if (rows.length < 1000 || typeof q.range !== 'function') break;
  }
  return map;
}

/**
 * Workspace-scoped live currency claims for a list of deal ids (GET-1937).
 * Batched in chunks of 100 UUIDs and paginated so large workspaces never exceed PostgREST URL limits.
 */
export async function loadDealCurrencyMap(db, workspaceId, dealIds) {
  const ids = [...new Set((dealIds ?? []).filter(Boolean))];
  const map = new Map();
  if (!ids.length) return map;
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    for (let from = 0; ; from += 1000) {
      const q = db.from('claims')
        .select('entity_id, value')
        .eq('workspace_id', workspaceId)
        .eq('property', 'currency')
        .in('entity_id', batch)
        .is('invalid_at', null)
        .order('id', { ascending: true });
      const { data, error } = typeof q.range === 'function' ? await q.range(from, from + 999) : await q;
      if (error) throw new Error(error.message ?? String(error));
      const rows = data ?? [];
      for (const c of rows) {
        const raw = c.value && typeof c.value === 'object' && 'value' in c.value ? c.value.value : c.value;
        const code = raw ? String(raw).trim().toUpperCase() : null;
        if (code) map.set(c.entity_id, code);
      }
      if (rows.length < 1000 || typeof q.range !== 'function') break;
    }
  }
  return map;
}

/** The file a workspace starts from: the defaults, written out, with what each one means. */
export function metricsBrainTemplate() {
  return [
    '---',
    'title: Metrics',
    `no_decision_counts_as_loss: ${METRIC_SETTINGS_DEFAULTS.no_decision_counts_as_loss}`,
    `quiet_after_days: ${METRIC_SETTINGS_DEFAULTS.quiet_after_days}`,
    '---',
    '',
    '# Metrics',
    '',
    'How this team counts its numbers. Every report, dashboard and agent reads these settings, so a number means the same thing everywhere it shows. Change one here (an admin accepts it) and every report follows.',
    '',
    '## no_decision_counts_as_loss',
    '',
    '`true`: a deal that closed with no decision counts as one we did not win, so win rate is won ÷ (won + lost + no decision). `false`: those deals are left out, so win rate is won ÷ (won + lost).',
    '',
    '## quiet_after_days',
    '',
    `An open deal with nothing on it (no call, meeting or email, either direction) for more than this many days is quiet. A deal never touched counts from the day it opened. The default is ${METRIC_SETTINGS_DEFAULTS.quiet_after_days}; a team on long enterprise cycles may raise it. The audit, the reports, the deals list and the quiet-deals skill all use this one number.`,
    '',
  ].join('\n');
}
