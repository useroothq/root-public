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

import { METRIC_SETTINGS_DEFAULTS, metricSettings, pct1, quietDeals, QUIET_DEAL_DEFINITION, WIN_RATE_DEFINITION, WIN_RATE_DECIDED_DEFINITION, CREATED_TO_WON_DEFINITION, WON_REVENUE_SHARE_DEFINITION, CUSTOMER_RETENTION_DEFINITION } from './rates.mjs';

// The rate maths and the settings live in ./rates.mjs (no imports, so the app can load it too).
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
    definition: () => 'How many times a deal\'s close date moved: a change of calendar day between consecutive entries of its close-date history, in the order they changed. The first value is not a move, and a sync writing the same date again is not one. A deal "slipped" when it moved twice or more.',
  },
  forecast_changes: {
    kind: 'measure', label: 'Forecast changes since a date', unit: 'count', served_by: 'GET /v2/report/forecast',
    definition: () => 'The deals that changed since the date, among those closing in the period then or now: new (opened since), pushed (close date moved later), pulled in (moved earlier), amount changed, won, lost, and closed with no decision (never counted as lost). Each with its count and summed amount. Read from the CRM\'s dated history, or from the snapshot your agent sent at or before the date.',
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
  const entries = [...rows].filter(r => Number.isFinite(at(r.changed_at))).sort((a, b) => at(a.changed_at) - at(b.changed_at))
    .map(r => ({ day: calendarDay(r.close_date), at: at(r.changed_at) })).filter(e => e.day);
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

/** The settings in a brain/METRICS.md text's front matter, cleaned. Pure. */
export function metricSettingsFromText(text) {
  const m = FM.exec(String(text ?? '').replace(/^﻿/, ''));
  if (!m) return metricSettings(null);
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
