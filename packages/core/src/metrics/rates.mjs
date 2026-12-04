// The semantic layer's rates (GET-1660): the settings and the rate maths, with no imports, so the
// app can load this one file through the `@metric-rates` alias (the way it loads `@plan-levels`)
// and show the same number the API does. Everything else in the registry is in ./index.mjs, which
// re-exports all of this. See that file for the rules every measure holds to.

/** What a workspace may decide about its numbers, and what it gets if it decides nothing. */
export const METRIC_SETTINGS_DEFAULTS = Object.freeze({
  // A deal that closed with no decision is a deal we did not win. Turning this off leaves those
  // deals out of the win rate, which reads higher and answers "when they decide, do they pick us".
  no_decision_counts_as_loss: true,
});

/** A workspace's settings, cleaned: unknown keys dropped, wrong types and gaps take the default. */
export function metricSettings(raw) {
  const out = { ...METRIC_SETTINGS_DEFAULTS };
  if (!raw || typeof raw !== 'object') return out;
  for (const [k, def] of Object.entries(METRIC_SETTINGS_DEFAULTS)) {
    if (typeof raw[k] === typeof def) out[k] = raw[k];
  }
  return out;
}

const n = (x) => (Number.isFinite(Number(x)) && Number(x) > 0 ? Math.floor(Number(x)) : 0);
/** A percentage to one decimal, or null when there is nothing to divide by. */
export const pct1 = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);

export const WIN_RATE_DEFINITION = (s) => s.no_decision_counts_as_loss
  ? 'Deals won as a share of every deal that closed in the window: won, lost, and closed with no decision. A deal that ended with no decision counts as one we did not win.'
  : 'Deals won as a share of the deals that closed won or lost in the window. Deals that closed with no decision are left out (this workspace\'s Metrics setting).';

export const WIN_RATE_DECIDED_DEFINITION = () =>
  'Deals won as a share of the deals that closed won or lost, whatever the workspace\'s win-rate setting. For comparing two groups of deals (inside the ICP against outside, one tier against another) and for model statistics, where a no-decision is neither side. Not the headline win rate.';

export const CREATED_TO_WON_DEFINITION = () =>
  'The value of deals won as a share of the value of pipeline created in the same window. Value, not count: one large deal moves it more than many small ones.';

export const WON_REVENUE_SHARE_DEFINITION = () =>
  'The value of the won deals in one group (an ICP criterion, inside the ICP) as a share of the value of every won deal counted beside it. Value, not count. Won deals with no value in the CRM add nothing to either side.';

/**
 * Win rate from outcome counts: the headline win rate, which follows the workspace's settings.
 * `share` is the unrounded fraction, for statistics; `value_pct` is what is shown.
 * @param {{ won?: number, lost?: number, no_decision?: number }} counts
 * @param {object} [settings] the workspace's Metrics settings from the Brain
 */
export function winRate(counts = {}, settings) {
  const s = metricSettings(settings);
  const won = n(counts?.won), lost = n(counts?.lost), no_decision = n(counts?.no_decision);
  const denominator = won + lost + (s.no_decision_counts_as_loss ? no_decision : 0);
  return { value_pct: pct1(won, denominator), share: denominator ? won / denominator : null, won, lost, no_decision, denominator, definition: WIN_RATE_DEFINITION(s) };
}

/** Win rate over decided deals only (won ÷ (won + lost)): for comparisons and models, never the headline. */
export function winRateDecided(counts = {}) {
  const won = n(counts?.won), lost = n(counts?.lost);
  const denominator = won + lost;
  return { value_pct: pct1(won, denominator), share: denominator ? won / denominator : null, won, lost, denominator, definition: WIN_RATE_DECIDED_DEFINITION() };
}

/** Outcome counts from deal rows carrying `outcome` ('won' | 'lost' | 'no_decision'). */
export function outcomeCounts(deals = []) {
  const c = { won: 0, lost: 0, no_decision: 0 };
  for (const d of deals ?? []) if (d?.outcome in c) c[d.outcome]++;
  return c;
}

/** Win rate straight from deal rows. */
export const winRateOf = (deals, settings) => winRate(outcomeCounts(deals), settings);

/** Won value as a share of pipeline value created in the same window. */
export function createdToWon({ won_usd, created_usd } = {}) {
  const w = Number(won_usd) || 0, c = Number(created_usd) || 0;
  return { value_pct: pct1(w, c), definition: CREATED_TO_WON_DEFINITION() };
}

export const CUSTOMER_RETENTION_DEFINITION = () =>
  'The share of customers in a group that did not churn: customers minus those that churned, over customers. A customer is a company with a deal won, a renewal decided or a subscription; it churned when a deal sits at the churned stage, a renewal deal was lost, or every subscription on it ended.';

/** Customer retention of one group: the customers that did not churn, over the customers. */
export function customerRetention({ customers, churned } = {}) {
  const c = Number(customers) || 0, x = Number(churned) || 0;
  return { value_pct: pct1(c - x, c), share: c > 0 ? (c - x) / c : null, customers: c, churned: x, definition: CUSTOMER_RETENTION_DEFINITION() };
}

/** Won value of one group as a share of all won value: how much of the revenue a criterion or segment brought. */
export function wonRevenueShare({ part_usd, total_usd } = {}) {
  const p = Number(part_usd) || 0, t = Number(total_usd) || 0;
  return { value_pct: pct1(p, t), share: t > 0 ? p / t : null, part_usd: p, total_usd: t, definition: WON_REVENUE_SHARE_DEFINITION() };
}

// ── windows (GET-1778) ──
//
// "The last N months" is calendar months, counted back from now to the same day of the month (a day
// past the end of a shorter month falls on its last day), never N x 30 days. Win/loss, the audit's
// 12 and 18 month windows and count mode's date filters all start their window here, so the same
// deals fall inside wherever the window is read.

export const MONTHS_WINDOW_DEFINITION = 'The last N months are calendar months: from the same day and time N months ago (the last day of a shorter month) up to now.';

/** The start of the last `months` calendar months before `now` (epoch ms, UTC). */
export function monthsBefore(now, months) {
  const d = new Date(now);
  const y = d.getUTCFullYear(), m = d.getUTCMonth() - Math.trunc(Number(months) || 0);
  const lastDay = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return Date.UTC(y, m, Math.min(d.getUTCDate(), lastDay), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds());
}
