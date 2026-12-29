// Coverage learned from past periods (GET-1930, part 2).
//
// A win rate says how many deals are won in the end. Coverage needs something else: how much of the
// pipeline open on the first day of a period closed won inside that period. Deals slip, some are lost,
// and some wins come from deals that did not exist on day one. This rebuilds the pipeline as it stood on
// the first day of each past quarter (or month) from the CRM's history and counts what became of it.
//
//   starting pipeline   deals opened before the period, not yet decided, whose close date AS IT STOOD on
//                       the first day fell inside the period
//   won from start      of those, won inside the period
//   slipped             of those, still open at the end or decided later
//   lost                of those, lost inside the period
//   created and won     deals opened inside the period and won inside it
//   coverage needed     starting pipeline ÷ everything won in the period, pooled over the periods read
//
// Pure, and no imports: the api, the worker and tests load it as it is. Deals use the CRM stage
// vocabulary (closed_won, closed_lost, disqualified, churned); churned deals are not new business and are
// left out. Amounts are today's amounts: the history keeps stage and close-date changes, not past amounts.

const WON = 'closed_won';
const LOST = new Set(['closed_lost', 'disqualified']);
const CLOSED = new Set(['closed_won', 'closed_lost', 'disqualified', 'churned']);

/** Fewest usable past periods before the learned number is used; below it the win rate is. */
export const LEARN_MIN_PERIODS = Object.freeze({ quarter: 4, month: 6 });
/** Most past periods read. Never further back than LEARN_MAX_MONTHS either. */
export const LEARN_MAX_PERIODS = Object.freeze({ quarter: 8, month: 24 });
export const LEARN_MAX_MONTHS = 24;

export const LEARNED_COVERAGE_DEFINITION = (kind = 'quarter') =>
  `Learned from up to ${LEARN_MAX_MONTHS} months of CRM history: for each past ${kind}, the pipeline open on its first day with a close date inside it, as the close date stood that day, against everything won in that ${kind}. Coverage needed = that starting pipeline ÷ won, pooled over the ${kind}s read (at least ${LEARN_MIN_PERIODS[kind]}). It already counts the deals that slip, the deals that are lost and the wins from deals created during the ${kind}. Amounts are today's amounts.`;

const time = (v) => { if (v == null || v === '') return NaN; const t = Date.parse(String(v).length === 10 ? `${v}T00:00:00Z` : v); return t; };
const amountOf = (d) => { const v = Number(d.amount); return d.amount != null && Number.isFinite(v) && v > 0 ? v : 0; };
const pct1 = (num, den) => (den > 0 ? Math.round((num / den) * 1000) / 10 : null);
const round1 = (x) => Math.round(x * 10) / 10;

/** The past periods that ended before `now`, newest first, within LEARN_MAX_MONTHS. */
export function pastPeriods(kind, now = Date.now()) {
  const d = new Date(now);
  const months = kind === 'month' ? 1 : 3;
  let y = d.getUTCFullYear();
  let m = kind === 'month' ? d.getUTCMonth() : Math.floor(d.getUTCMonth() / 3) * 3;
  const floor = Date.UTC(y, m - LEARN_MAX_MONTHS, 1);
  const out = [];
  for (let i = 0; i < LEARN_MAX_PERIODS[kind]; i++) {
    m -= months;
    const start = Date.UTC(y, m, 1), end = Date.UTC(y, m + months, 1);
    if (start < floor) break;
    const s = new Date(start);
    const id = kind === 'month'
      ? `${s.getUTCFullYear()}-${String(s.getUTCMonth() + 1).padStart(2, '0')}`
      : `${s.getUTCFullYear()}-Q${Math.floor(s.getUTCMonth() / 3) + 1}`;
    out.push({ id, start, end });
  }
  return out;
}

const byDeal = (rows) => {
  const m = new Map();
  for (const r of rows ?? []) {
    const t = time(r.changed_at);
    if (!r.deal_id || !Number.isFinite(t)) continue;
    if (!m.has(r.deal_id)) m.set(r.deal_id, []);
    m.get(r.deal_id).push({ ...r, t });
  }
  for (const xs of m.values()) xs.sort((a, b) => a.t - b.t);
  return m;
};

/** When a closed deal was decided: the move into its closed stage after its last open stage, else its close date. */
function decidedAt(deal, stages) {
  if (!CLOSED.has(deal.stage)) return null;
  let lastOpen = -Infinity;
  for (const s of stages) if (!CLOSED.has(s.stage)) lastOpen = s.t;
  const move = stages.find(s => s.t > lastOpen && CLOSED.has(s.stage));
  if (move) return move.t;
  const c = time(deal.close_date);
  return Number.isFinite(c) ? c : null;
}

/** The close date as it stood at `t`, and whether that is known or a best guess. */
function closeDateAt(deal, history, t) {
  let at = null;
  for (const h of history) { if (h.t <= t) at = h; else break; }
  if (at) return { close: time(at.close_date), estimated: false };
  if (history.length) return { close: time(history[0].close_date), estimated: true };
  return { close: time(deal.close_date), estimated: true };
}

/**
 * Coverage learned from the CRM's past periods. Pure.
 *   deals              [{ id, stage, amount, close_date, opened_at, archived }]
 *   stage_history      [{ deal_id, stage, changed_at }]
 *   close_date_history [{ deal_id, close_date, changed_at }]
 *   kind               'quarter' | 'month'
 */
export function learnCoverage({ deals = [], stage_history = [], close_date_history = [], kind = 'quarter', now = Date.now() } = {}) {
  const k = kind === 'month' ? 'month' : 'quarter';
  const stages = byDeal(stage_history), closes = byDeal(close_date_history);
  const rows = deals.filter(d => d && !d.archived && d.stage !== 'churned').map(d => {
    const outcome = d.stage === WON ? 'won' : LOST.has(d.stage) ? 'lost' : CLOSED.has(d.stage) ? 'other' : 'open';
    const currency = d.currency ? String(d.currency).trim().toUpperCase() : null;
    return { d, outcome, currency, opened: time(d.opened_at), decided: decidedAt(d, stages.get(d.id) ?? []), amount: amountOf(d), closes: closes.get(d.id) ?? [] };
  });
  const noOpened = rows.filter(r => !Number.isFinite(r.opened)).length;

  let estimated = 0;
  const rawPeriods = pastPeriods(k, now).map(({ id, start, end }) => {
    let start_usd = 0, start_deals = 0, won_from_start = 0, lost = 0, slipped = 0, won_total = 0, won_created = 0, created = 0, created_deals = 0;
    const periodCurrencies = new Set();
    const startCurrencies = new Set();
    const wonFromStartCurrencies = new Set();
    const lostCurrencies = new Set();
    const slippedCurrencies = new Set();
    const wonCreatedCurrencies = new Set();
    const createdCurrencies = new Set();
    const wonCurrencies = new Set();
    for (const r of rows) {
      if (Number.isFinite(r.opened) && r.opened >= start && r.opened < end) {
        created += r.amount;
        created_deals++;
        if (r.amount > 0 && r.currency) createdCurrencies.add(r.currency);
      }
      const wonHere = r.outcome === 'won' && r.decided != null && r.decided >= start && r.decided < end;
      if (wonHere) {
        won_total += r.amount;
        if (r.amount > 0 && r.currency) { periodCurrencies.add(r.currency); wonCurrencies.add(r.currency); }
        if (Number.isFinite(r.opened) && r.opened >= start) {
          won_created += r.amount;
          if (r.amount > 0 && r.currency) wonCreatedCurrencies.add(r.currency);
        }
      }
      if (!Number.isFinite(r.opened) || r.opened >= start) continue;
      if (r.decided != null && r.decided < start) continue;
      const cd = closeDateAt(r.d, r.closes, start);
      if (!Number.isFinite(cd.close) || cd.close < start || cd.close >= end) continue;
      if (cd.estimated) estimated++;
      start_deals++;
      start_usd += r.amount;
      if (r.amount > 0 && r.currency) { periodCurrencies.add(r.currency); startCurrencies.add(r.currency); }
      if (wonHere) {
        won_from_start += r.amount;
        if (r.amount > 0 && r.currency) wonFromStartCurrencies.add(r.currency);
      } else if (r.outcome === 'lost' && r.decided >= start && r.decided < end) {
        lost += r.amount;
        if (r.amount > 0 && r.currency) lostCurrencies.add(r.currency);
      } else {
        slipped += r.amount;
        if (r.amount > 0 && r.currency) slippedCurrencies.add(r.currency);
      }
    }
    const mixedStart = startCurrencies.size > 1;
    const mixedWonFromStart = wonFromStartCurrencies.size > 1;
    const mixedLost = lostCurrencies.size > 1;
    const mixedSlipped = slippedCurrencies.size > 1;
    const mixedWonCreated = wonCreatedCurrencies.size > 1;
    const mixedCreated = createdCurrencies.size > 1;
    const mixedWon = wonCurrencies.size > 1;
    const mixedRatio = new Set([...startCurrencies, ...wonCurrencies]).size > 1;
    const mixedConv = new Set([...startCurrencies, ...wonFromStartCurrencies]).size > 1;
    return {
      _currencies: [...periodCurrencies],
      id, start: new Date(start).toISOString(), end: new Date(end - 1).toISOString(),
      starting_pipeline_usd: mixedStart ? null : Math.round(start_usd), starting_deals: start_deals,
      won_from_start_usd: mixedWonFromStart ? null : Math.round(won_from_start),
      slipped_usd: mixedSlipped ? null : Math.round(slipped),
      lost_usd: mixedLost ? null : Math.round(lost),
      won_created_in_period_usd: mixedWonCreated ? null : Math.round(won_created),
      won_total_usd: mixedWon ? null : Math.round(won_total),
      pipeline_created_usd: mixedCreated ? null : Math.round(created), deals_created: created_deals,
      ...(mixedCreated ? { created_currencies: [...createdCurrencies].sort() } : {}),
      conversion_pct: mixedConv ? null : pct1(won_from_start, start_usd),
      coverage_x: !mixedRatio && won_total > 0 && start_usd > 0 ? round1(start_usd / won_total) : null,
      // Include periods with starting pipeline even when won_total === 0 so zero-win quarters are not
      // silently dropped from pooled coverage (GET-1937).
      usable: start_usd > 0,
    };
  });

  const usedRaw = rawPeriods.filter(p => p.usable);
  const currencies = [...new Set(usedRaw.flatMap(p => p._currencies))].sort();
  const periods = rawPeriods.map(({ _currencies, ...p }) => p);
  const used = periods.filter(p => p.usable);
  const sum = (key) => used.reduce((a, p) => a + p[key], 0);
  const start = sum('starting_pipeline_usd'), won = sum('won_total_usd');
  const caveats = ['Amounts are today\'s amounts: the CRM history keeps stage and close-date changes, not what a deal was worth on a past day.'];
  const startDeals = used.reduce((a, p) => a + p.starting_deals, 0);
  if (estimated > 0) caveats.push(`${estimated} of the deals counted in a starting pipeline had no close-date history from before that day, so their close date is a best guess (the earliest recorded, else today's).`);
  if (noOpened > 0) caveats.push(`${noOpened} deal${noOpened === 1 ? ' has' : 's have'} no created date and could not be placed in a starting pipeline.`);
  const base = {
    kind: k, periods_used: used.length, periods_needed: LEARN_MIN_PERIODS[k], periods, currencies,
    estimated_close_dates: estimated, starting_deals: startDeals, caveats, definition: LEARNED_COVERAGE_DEFINITION(k),
  };
  if (currencies.length > 1) {
    return { status: 'mixed_currency', ratio: null, needed_coverage_x: null, range_x: null, conversion_pct: null, slipped_pct: null, lost_pct: null, created_in_period_share_pct: null, ...base };
  }
  if (used.length < LEARN_MIN_PERIODS[k] || !(start > 0)) {
    return { status: 'too_little_history', ratio: null, needed_coverage_x: null, range_x: null, conversion_pct: null, slipped_pct: null, lost_pct: null, created_in_period_share_pct: null, ...base };
  }
  if (!(won > 0)) {
    return { status: 'no_wins', ratio: null, needed_coverage_x: null, range_x: null, conversion_pct: 0, slipped_pct: pct1(sum('slipped_usd'), start), lost_pct: pct1(sum('lost_usd'), start), created_in_period_share_pct: null, ...base };
  }
  const xs = used.filter(p => p.won_total_usd > 0).map(p => p.starting_pipeline_usd / p.won_total_usd);
  const ratio = start / won;
  return {
    status: 'learned', ratio, needed_coverage_x: round1(ratio),
    range_x: xs.length ? { low: round1(Math.min(...xs)), high: round1(Math.max(...xs)) } : null,
    conversion_pct: pct1(sum('won_from_start_usd'), start),
    slipped_pct: pct1(sum('slipped_usd'), start),
    lost_pct: pct1(sum('lost_usd'), start),
    created_in_period_share_pct: pct1(sum('won_created_in_period_usd'), won),
    ...base,
  };
}
