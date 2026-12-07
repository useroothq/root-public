import { winRateDecided, customerRetention, monthsBefore, closeDateMoves, CLOSE_DATE_SLIPPED_MIN_MOVES, metricSettings, daysQuiet, isQuietDeal, QUIET_DEAL_DEFINITION } from '@useroothq/core';
import { NOT_COUNTABLE, FROM_ROOT } from './countPlan.mjs';
// The GTM audit's check register (GET-1670). Open source since GET-1722 (it was kept
// private as the RevOps method, principle 6, until every feature was opened).
//
// Each rule is one check a RevOps lead would run by hand: an id and a version, the area it belongs to,
// its severity, the population it is measured on, the defect it looks for, and the thresholds that turn
// a rate into a colour. The arithmetic is here, in code, never in the model: the same snapshot gives the
// same numbers on every run, and every finding carries the record ids behind it.
//
// Rules run on a SNAPSHOT, not on the database, so the same register serves every way in:
// our warehouse (loadWarehouseSnapshot), a snapshot the user's own agent read through its CRM
// connector (GET-1677), or a fixture in a test.
//
//   snapshot = { as_of, source, deals[], stage_history[], accounts[], close_date_history?[], buyer_timing?[] }
//   deal     = { id, name, amount, currency, pipeline_id, stage, stage_label, close_date, opened_at,
//                owner_id, account_id, lost_reason, archived, last_touch_at }
//   stage_history row = { deal_id, stage, stage_label, changed_at }
//   account  = { id, name, domain, owner_id, archived }
//   close_date_history row = { deal_id, close_date, changed_at }   (GET-1747: the CRM's property history)
//   buyer_timing row = { deal_id, starts_on, ends_on, said_at, claim_id }   (GET-1747: a dated timing a buyer
//                      stated on a call or in email; only Root's own graph carries it, never an agent snapshot)
//
// Measurement rules (Five Dots' published method, which is right, plus ours):
//   - rate = affected eligible ÷ eligible, over distinct records.
//   - zero eligible is not_applicable: never 100%, never a finding.
//   - data a rule needs but the snapshot does not carry is not_assessed, with the reason. Never a guess.
//   - rates are never added across rules; the scorecard takes the worst colour, not a sum.
//   - time thresholds come from this workspace: its own deals, or its Metrics settings (quiet_after_days),
//     never a number of days hidden in a rule.
//   - a duplicate is a candidate until a person says otherwise.

export const RUBRIC_VERSION = '2026.12.7';

const DAY = 86_400_000;
const TERMINAL = new Set(['closed_won', 'closed_lost', 'disqualified', 'churned']);
const WEIGHT = { high: 3, medium: 2, low: 1 };
const SAMPLE_CAP = 10;
// The product's tier cut-offs (core db/scorecard.ts). A score under tier_3 is outside the ICP. The
// workspace's own cut-offs ride on snapshot.icp.thresholds when it has set them.
const DEFAULT_TIER_THRESHOLDS = { tier_1: 85, tier_2: 70, tier_3: 50 };
const ICP_WINDOW_MONTHS = 18;

const t = (v) => (v ? Date.parse(v) : NaN);
const known = (v) => Number.isFinite(t(v));
export const isOpen = (d) => !d.archived && !TERMINAL.has(d.stage);
export const isWon = (d) => !d.archived && d.stage === 'closed_won';
export const isLost = (d) => !d.archived && d.stage === 'closed_lost';
// The last N calendar months (the metrics registry's window, GET-1778), the same window win/loss reads.
const withinMonths = (iso, months, now) => known(iso) && t(iso) >= monthsBefore(now, months) && t(iso) <= now;

function median(xs) {
  const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
  if (!v.length) return null;
  const m = v.length >> 1;
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

/** A domain as people mean it: no protocol, no www, no path, lower case. */
export function normDomain(d) {
  if (!d) return null;
  const s = String(d).trim().toLowerCase().replace(/^[a-z]+:\/\//, '').replace(/^www\./, '').split(/[/?#]/)[0];
  return s || null;
}

// ── what the workspace's own deals say ──────────────────────────────────────

// When an open deal counts as gone quiet: the metrics registry's quiet_deals, with the workspace's
// quiet_after_days from brain/METRICS.md (GET-1826). This used to be twice the median gap on the open
// deals, kept between 30 and 90 days, which disagreed with every other report and skill; a deal never
// touched was left out. One number now, the same one the reports, the deals list and the skills use.
const asQuietDeal = (d) => ({ last_activity_at: d.last_touch_at ?? null, opened_at: d.opened_at ?? null });

/** A date as its calendar day (YYYY-MM-DD, UTC), from ISO or epoch milliseconds (HubSpot). Null when unreadable. */
function dayOf(v) {
  if (v == null || v === '') return null;
  const s = String(v).trim();
  const ms = /^\d{10,13}$/.test(s) ? Number(s) * (s.length === 10 ? 1000 : 1) : Date.parse(s);
  return Number.isFinite(ms) ? new Date(ms).toISOString().slice(0, 10) : null;
}

// closeDateMoves lives in the metrics registry (GET-1782), shared with crm_coverage.
export { closeDateMoves };

/** Each deal's stage periods from its history: [{ deal_id, stage_label, entered, left }]. */
function stagePeriods(history) {
  const byDeal = new Map();
  for (const h of history ?? []) {
    if (!known(h.changed_at)) continue;
    if (!byDeal.has(h.deal_id)) byDeal.set(h.deal_id, []);
    byDeal.get(h.deal_id).push(h);
  }
  const out = [];
  for (const [dealId, rows] of byDeal) {
    rows.sort((a, b) => t(a.changed_at) - t(b.changed_at));
    rows.forEach((r, i) => out.push({
      deal_id: dealId, stage: r.stage, stage_label: r.stage_label ?? r.stage,
      entered: t(r.changed_at), left: i + 1 < rows.length ? t(rows[i + 1].changed_at) : null,
    }));
  }
  return out;
}

// ── context computed once per run ───────────────────────────────────────────

function contextFor(snapshot, now) {
  const settings = metricSettings(snapshot.metric_settings);
  const deals = (snapshot.deals ?? []).filter(d => !d.archived);
  const open = deals.filter(isOpen);
  const periods = stagePeriods(snapshot.stage_history);
  const medianByStage = new Map();
  const finished = new Map();
  for (const p of periods) {
    if (p.left == null || TERMINAL.has(p.stage)) continue;
    if (!finished.has(p.stage_label)) finished.set(p.stage_label, []);
    finished.get(p.stage_label).push((p.left - p.entered) / DAY);
  }
  for (const [label, xs] of finished) if (xs.length >= 5) medianByStage.set(label, median(xs));
  const currentEntry = new Map();
  for (const p of periods) if (p.left == null) currentEntry.set(p.deal_id, p);
  const stallDays = settings.quiet_after_days;
  const touchCoverage = open.length ? open.filter(d => known(d.last_touch_at)).length / open.length : 0;
  const stale = open.filter(d => isQuietDeal(asQuietDeal(d), settings, now));
  const accounts = (snapshot.accounts ?? []).filter(a => !a.archived);
  const accountById = new Map(accounts.map(a => [a.id, a]));
  // scored: false when the companies came without Root's ICP scores (a snapshot the user's agent sent,
  // GET-1677): the checks that need a score say not assessed rather than count every company as unscored.
  const icp = { written: snapshot.icp?.written ?? null, thresholds: snapshot.icp?.thresholds ?? DEFAULT_TIER_THRESHOLDS, scored: snapshot.icp?.scored !== false };
  // Close-date history by deal (PIPE-08), null when the snapshot carries none.
  const closeHistory = Array.isArray(snapshot.close_date_history) && snapshot.close_date_history.length ? new Map() : null;
  for (const h of closeHistory ? snapshot.close_date_history : []) {
    if (!closeHistory.has(h.deal_id)) closeHistory.set(h.deal_id, []);
    closeHistory.get(h.deal_id).push(h);
  }
  // The latest dated timing a buyer stated, by deal (PIPE-09). Undefined when the snapshot cannot carry it.
  const buyerTiming = Array.isArray(snapshot.buyer_timing) ? new Map() : null;
  // Only timing said since the deal was opened is about this deal; one filed on the deal beats one read from its
  // company, then the latest said wins.
  const openedOf = new Map(open.map(d => [d.id, d.opened_at]));
  const rank = (b) => [b.filed ? 1 : 0, t(b.said_at) || 0];
  for (const b of buyerTiming ? snapshot.buyer_timing : []) {
    if (!dayOf(b.starts_on) || !openedOf.has(b.deal_id)) continue;
    const opened = openedOf.get(b.deal_id);
    if (known(opened) && known(b.said_at) && t(b.said_at) < t(opened)) continue;
    const prev = buyerTiming.get(b.deal_id);
    const [f, s] = rank(b), [pf, ps] = prev ? rank(prev) : [-1, -1];
    if (f > pf || (f === pf && s > ps)) buyerTiming.set(b.deal_id, b);
  }
  // Subscriptions on companies (the HubSpot commerce sync), when the snapshot carries them: [{ account_id, status }].
  const subscriptions = (snapshot.subscriptions ?? []).filter(x => x?.account_id);
  return { now, settings, source: snapshot.source ?? null, deals, open, periods, medianByStage, currentEntry, stallDays, touchCoverage, stale, accounts, accountById, icp, subscriptions, closeHistory, buyerTiming };
}

// ── the register ────────────────────────────────────────────────────────────
//
// A rule's measure(ctx) returns { eligible: record[], affected: record[], extra? } or
// { status: 'not_assessed', reason }. `finding` turns a count into the line a reader sees.

/** The deal's company's ICP score, or null when the company has none or is unknown. */
const icpScoreOf = (ctx, d) => {
  const s = ctx.accountById.get(d.account_id)?.icp_score;
  return s == null || !Number.isFinite(Number(s)) ? null : Number(s);
};
const insideIcp = (ctx, score) => score >= ctx.icp.thresholds.tier_3;
const valueShare = (part, whole) => {
  const v = (xs) => xs.reduce((a, d) => a + (Number(d.amount) || 0), 0);
  return v(whole) > 0 ? v(part) / v(whole) : null;
};
// A snapshot from the user's own agent (records or counts) holds names and domains, not the firmographics Root
// scores a company on, so neither mode carries a score (GET-1778). Only a CRM synced to Root does.
export const UNSCORED_REASON = 'The companies your agent sent carry no ICP score: Root scores a company from what it knows about it, not from a name and a domain. Fit against the ICP is measured once the CRM is synced to Root.';
const UNSCORED = { status: 'not_assessed', reason: UNSCORED_REASON };
const pctText = (x) => `${Math.round(x * 100)}%`;

const RENEWAL_NAME = /\b(renewal|renew|renewals|verl[aä]ngerung|upsell|up-sell|expansion|expand)\b/i;
// HubSpot subscription statuses that mean the customer stopped paying.
const ENDED_SUBSCRIPTION = new Set(['canceled', 'cancelled', 'expired']);
const DRIFT_WINDOW_MONTHS = 3; // a quarter, in calendar months like every other window (GET-1778)
// ICP-04 reads a renewal (lost: the customer left) apart from an upsell or expansion (lost: they stayed, and did not buy more).
const RENEWAL_ONLY = /\b(renewal|renew|renewals|verl[aä]ngerung)\b/i;
const EXPANSION_NAME = /\b(upsell|up-sell|expansion|expand)\b/i;
const retention = (customers, churned) => customerRetention({ customers: customers.length, churned: churned.length }).share;

/**
 * ICP-04's customers, each told inside or outside the ICP: companies with a deal won (a first sale, a
 * renewal or an expansion) or a subscription, and an ICP score. churned: a deal at the churned stage, a
 * renewal lost, or only ended subscriptions. expanded: an upsell or expansion deal won.
 */
function customersByFit(ctx) {
  const byAccount = new Map();
  const at = (id) => { if (!byAccount.has(id)) byAccount.set(id, { id, won: false, churned: false, expanded: false, subs: [] }); return byAccount.get(id); };
  for (const d of ctx.deals) {
    if (!d.account_id) continue;
    const renewal = RENEWAL_ONLY.test(d.name ?? '');
    if (isWon(d)) { at(d.account_id).won = true; if (EXPANSION_NAME.test(d.name ?? '')) at(d.account_id).expanded = true; }
    // A deal at the churned stage, or a renewal lost, means the company was a customer that left,
    // even when its first won deal is not in the CRM. A lost upsell or expansion is not churn.
    if (d.stage === 'churned' || (renewal && isLost(d))) { at(d.account_id).won = true; at(d.account_id).churned = true; }
  }
  for (const x of ctx.subscriptions) at(x.account_id).subs.push(String(x.status ?? '').toLowerCase());
  const inside = [], outside = [];
  for (const c of byAccount.values()) {
    if (!c.won && !c.subs.length) continue;
    if (c.subs.length && c.subs.every(st => ENDED_SUBSCRIPTION.has(st))) c.churned = true;
    const a = ctx.accountById.get(c.id);
    const score = a?.icp_score == null || !Number.isFinite(Number(a.icp_score)) ? null : Number(a.icp_score);
    if (score == null) continue;
    (insideIcp(ctx, score) ? inside : outside).push({ ...c, name: a?.name ?? null });
  }
  return { inside, outside };
}

export const RULES = [
  {
    id: 'ICP-01', version: 1, area: 'icp', severity: 'high', thresholds: { yellow: 0.5, red: 1 },
    title: 'A written ideal customer profile the whole team works from',
    finding: 'no written ICP in the Brain',
    measure: (ctx) => {
      if (ctx.icp.written == null) return { status: 'not_assessed', reason: 'Could not read the Brain to see whether an ICP is written down.' };
      const me = { id: 'workspace', name: 'Ideal customer profile' };
      return { eligible: [me], affected: ctx.icp.written ? [] : [me] };
    },
  },
  {
    id: 'ICP-02', version: 1, area: 'icp', severity: 'medium', thresholds: { yellow: 0.2, red: 0.4 },
    title: 'Deals won in the last 18 months at companies outside the ICP',
    finding: 'won deals in the last 18 months went to companies outside the ICP',
    measure: (ctx) => {
      if (!ctx.icp.scored) return UNSCORED;
      const eligible = ctx.deals.filter(d => isWon(d) && withinMonths(d.close_date, ICP_WINDOW_MONTHS, ctx.now) && icpScoreOf(ctx, d) != null);
      const affected = eligible.filter(d => !insideIcp(ctx, icpScoreOf(ctx, d)));
      return { eligible, affected, extra: { value_share: valueShare(affected, eligible), icp_line: ctx.icp.thresholds.tier_3 } };
    },
  },
  {
    id: 'ICP-03', version: 1, area: 'icp', severity: 'high', thresholds: { yellow: 0, red: 1 },
    title: 'Win rate inside the ICP against outside it, over the last 18 months',
    finding: 'the ICP does not win more often than the rest',
    measure: (ctx) => {
      if (!ctx.icp.scored) return UNSCORED;
      // The decided-deals win rate (GET-1660 registry): won / (won + lost). A comparison of two groups, so a
      // no-decision is neither side, whatever the workspace's headline win-rate setting.
      const decided = ctx.deals.filter(d => (isWon(d) || isLost(d)) && withinMonths(d.close_date, ICP_WINDOW_MONTHS, ctx.now) && icpScoreOf(ctx, d) != null);
      const inside = decided.filter(d => insideIcp(ctx, icpScoreOf(ctx, d)));
      const outside = decided.filter(d => !insideIcp(ctx, icpScoreOf(ctx, d)));
      if (inside.length < 5 || outside.length < 5) {
        return { status: 'not_assessed', reason: `Too few decided deals to compare: ${inside.length} inside the ICP and ${outside.length} outside, at least 5 each needed.` };
      }
      const rate = (xs) => { const won = xs.filter(isWon).length; return winRateDecided({ won, lost: xs.length - won }).share; };
      const ri = rate(inside), ro = rate(outside);
      const rag = ri >= ro + 0.1 ? 'green' : ri >= ro ? 'yellow' : 'red';
      return {
        eligible: decided, affected: [],
        judge: { rag, finding: `Win rate is ${pctText(ri)} inside the ICP against ${pctText(ro)} outside (${inside.length} and ${outside.length} decided deals)` },
        extra: { win_rate_inside: ri, win_rate_outside: ro, n_inside: inside.length, n_outside: outside.length, definition: `${winRateDecided().definition} Deals closed in the last 18 months.` },
      };
    },
  },
  {
    id: 'ICP-04', version: 1, area: 'icp', severity: 'medium', thresholds: { yellow: 0, red: 1 },
    title: 'Retention and expansion inside the ICP against outside it',
    finding: 'customers inside the ICP do not stay longer than the rest',
    measure: (ctx) => {
      if (!ctx.icp.scored) return UNSCORED;
      const hasRenewals = ctx.deals.some(d => RENEWAL_NAME.test(d.name ?? '') && (isWon(d) || isLost(d)));
      const hasChurn = ctx.deals.some(d => d.stage === 'churned');
      // Billing counts only on companies in this snapshot.
      const hasSubs = ctx.subscriptions.some(x => ctx.accountById.has(x.account_id));
      if (!hasRenewals && !hasChurn && !hasSubs) {
        return { status: 'not_assessed', reason: 'No renewals, expansion, churn or billing in the CRM: no renewal or expansion deals, no churned deals and no subscriptions on companies. Retention inside against outside the ICP cannot be measured until one of them is recorded.' };
      }
      const { inside, outside } = customersByFit(ctx);
      if (inside.length < 5 || outside.length < 5) {
        return { status: 'not_assessed', reason: `Too few customers to compare: ${inside.length} inside the ICP and ${outside.length} outside, at least 5 each needed.` };
      }
      if (![...inside, ...outside].some(c => c.churned)) {
        return { status: 'not_assessed', reason: `No customer churn is recorded on either side (${inside.length} customers inside the ICP, ${outside.length} outside): no churned deals, lost renewals or ended subscriptions, so retention cannot be told apart yet.` };
      }
      const ri = retention(inside, inside.filter(c => c.churned)), ro = retention(outside, outside.filter(c => c.churned));
      const share = (xs, f) => xs.filter(f).length / xs.length;
      const rag = ri >= ro + 0.05 ? 'green' : ri >= ro ? 'yellow' : 'red';
      return {
        eligible: [...inside, ...outside], affected: inside.filter(c => c.churned),
        judge: { rag, finding: `${pctText(ri)} of customers inside the ICP stayed, against ${pctText(ro)} outside (${inside.length} and ${outside.length} customers)` },
        extra: {
          retention_inside: ri, retention_outside: ro,
          expansion_inside: share(inside, c => c.expanded), expansion_outside: share(outside, c => c.expanded),
          n_inside: inside.length, n_outside: outside.length,
          sources: { renewal_deals: hasRenewals, churned_deals: hasChurn, subscriptions: hasSubs },
          definition: 'A customer is a company with a deal won or a subscription, and an ICP score. It churned when a deal sits at the churned stage, a renewal deal was lost (a lost upsell or expansion is not churn), or every subscription on it ended (canceled or expired, as first synced: a subscription canceled after Root first read it still reads as live, so subscription churn is undercounted). Retention is customer_retention, the share of customers that did not churn; expansion the share with an upsell or expansion deal won (deal names that say upsell or expansion; a plain renewal won is retention, not expansion).',
        },
      };
    },
  },
  {
    id: 'ICP-05', version: 1, area: 'icp', severity: 'low', thresholds: { yellow: 0.1, red: 0.3 },
    title: 'Companies with an open deal and no ICP score',
    finding: 'companies with an open deal have no ICP score',
    measure: (ctx) => {
      if (!ctx.icp.scored) return UNSCORED;
      const ids = [...new Set(ctx.open.map(d => d.account_id).filter(Boolean))];
      const eligible = ids.map(id => ctx.accountById.get(id) ?? { id, name: null, icp_score: null });
      return { eligible, affected: eligible.filter(a => a.icp_score == null || !Number.isFinite(Number(a.icp_score))) };
    },
  },
  {
    id: 'ICP-06', version: 1, area: 'icp', severity: 'high', thresholds: { yellow: 0.15, red: 0.3 },
    title: 'Open deals at companies outside the ICP',
    finding: 'open deals sit at companies outside the ICP',
    measure: (ctx) => {
      if (!ctx.icp.scored) return UNSCORED;
      const eligible = ctx.open.filter(d => icpScoreOf(ctx, d) != null);
      const affected = eligible.filter(d => !insideIcp(ctx, icpScoreOf(ctx, d)));
      return { eligible, affected, extra: { value_share: valueShare(affected, eligible), icp_line: ctx.icp.thresholds.tier_3 } };
    },
  },
  {
    id: 'ICP-07', version: 1, area: 'icp', severity: 'medium', thresholds: { yellow: 0.05, red: 0.15 },
    title: 'ICP drift: deals won last quarter outside the ICP, against the 18 months before',
    finding: 'deals won last quarter moved outside the ICP',
    measure: (ctx) => {
      if (!ctx.icp.scored) return UNSCORED;
      const scoredWin = (d) => isWon(d) && icpScoreOf(ctx, d) != null && known(d.close_date) && t(d.close_date) <= ctx.now;
      const quarterStart = monthsBefore(ctx.now, DRIFT_WINDOW_MONTHS);
      const beforeStart = monthsBefore(quarterStart, ICP_WINDOW_MONTHS);
      const quarter = ctx.deals.filter(d => scoredWin(d) && t(d.close_date) >= quarterStart);
      const before = ctx.deals.filter(d => scoredWin(d) && t(d.close_date) < quarterStart && t(d.close_date) >= beforeStart);
      if (quarter.length < 3) return { status: 'not_assessed', reason: `Too few deals won in the last ${DRIFT_WINDOW_MONTHS} months to read a drift: ${quarter.length}, at least 3 needed.` };
      if (before.length < 5) return { status: 'not_assessed', reason: `Too few deals won in the 18 months before the last ${DRIFT_WINDOW_MONTHS} months to compare against: ${before.length}, at least 5 needed.` };
      const outside = (xs) => xs.filter(d => !insideIcp(ctx, icpScoreOf(ctx, d)));
      const now = outside(quarter).length / quarter.length, then = outside(before).length / before.length;
      const drift = now - then;
      const rag = drift > 0.15 ? 'red' : drift > 0.05 ? 'yellow' : 'green';
      return {
        eligible: quarter, affected: outside(quarter),
        judge: { rag, finding: `${outside(quarter).length} of ${quarter.length} deals won in the last ${DRIFT_WINDOW_MONTHS} months were outside the ICP (${pctText(now)}), against ${pctText(then)} in the 18 months before` },
        extra: {
          share_outside_quarter: now, share_outside_before: then, drift, n_quarter: quarter.length, n_before: before.length,
          value_share_outside_quarter: valueShare(outside(quarter), quarter), icp_line: ctx.icp.thresholds.tier_3,
          definition: `Deals won in the last ${DRIFT_WINDOW_MONTHS} calendar months at companies whose ICP score is under the ICP line, as a share of the deals won then, against the same share over the 18 months before. Scored with each company's current ICP score. Drift is the difference; over 5 points is yellow, over 15 red.`,
        },
      };
    },
  },
  {
    id: 'PIPE-01', version: 2, area: 'pipeline', severity: 'high', thresholds: { yellow: 0.1, red: 0.25 },
    title: 'Open deals with nothing on them for longer than the team counts as quiet',
    finding: 'open deals have gone quiet',
    measure(ctx) {
      if (!ctx.open.length) return { eligible: [], affected: [] };
      if (ctx.touchCoverage < 0.5) {
        return { status: 'not_assessed', reason: 'Fewer than half the open deals have any activity linked to them, so quiet cannot be told from unrecorded. Connect email, calendar or a note-taker, or log activity on the deals.' };
      }
      // Every open deal whose days quiet are known, the never-touched ones too (from the day they opened).
      const eligible = ctx.open.filter(d => daysQuiet(asQuietDeal(d), ctx.now) != null);
      const value = (xs) => xs.reduce((a, d) => a + (Number(d.amount) || 0), 0);
      const ev = value(eligible);
      return {
        eligible, affected: ctx.stale,
        extra: {
          threshold_days: ctx.stallDays, never_touched: ctx.stale.filter(d => !known(d.last_touch_at)).length,
          affected_value_share: ev > 0 ? value(ctx.stale) / ev : null, definition: QUIET_DEAL_DEFINITION(ctx.settings),
        },
      };
    },
  },
  {
    id: 'PIPE-02', version: 1, area: 'pipeline', severity: 'high', thresholds: { yellow: 0.05, red: 0.15 },
    title: 'Open deals whose close date is already in the past',
    finding: 'open deals have a close date in the past',
    measure: (ctx) => ({ eligible: ctx.open, affected: ctx.open.filter(d => known(d.close_date) && t(d.close_date) < ctx.now) }),
  },
  {
    id: 'PIPE-03', version: 1, area: 'pipeline', severity: 'medium', thresholds: { yellow: 0.05, red: 0.2 },
    title: 'Open deals with no close date or no amount',
    finding: 'open deals have no close date or no amount',
    measure: (ctx) => ({ eligible: ctx.open, affected: ctx.open.filter(d => !known(d.close_date) || !(Number(d.amount) > 0)) }),
  },
  {
    id: 'PIPE-04', version: 1, area: 'pipeline', severity: 'medium', thresholds: { yellow: 0.2, red: 0.5 },
    title: 'Deals lost in the last 12 months with no lost reason',
    finding: 'lost deals in the last 12 months have no reason',
    measure: (ctx) => {
      const eligible = ctx.deals.filter(d => isLost(d) && withinMonths(d.close_date, 12, ctx.now));
      return { eligible, affected: eligible.filter(d => !d.lost_reason || !String(d.lost_reason).trim()) };
    },
  },
  {
    id: 'PIPE-05', version: 1, area: 'renewals', severity: 'high', thresholds: { yellow: 0.01, red: 0.05 },
    title: 'Renewals or upsells sitting in a new-business pipeline (by deal name)',
    finding: 'open deals in a new-business pipeline look like renewals or upsells',
    measure: (ctx) => {
      // A pipeline is new business when most of its deals do not read as renewals. A renewals pipeline is not a finding.
      const byPipe = new Map();
      for (const d of ctx.deals) {
        const k = d.pipeline_id ?? '_';
        if (!byPipe.has(k)) byPipe.set(k, { n: 0, ren: 0 });
        const p = byPipe.get(k); p.n++; if (RENEWAL_NAME.test(d.name ?? '')) p.ren++;
      }
      const newBusiness = (d) => { const p = byPipe.get(d.pipeline_id ?? '_'); return p && p.ren / p.n < 0.5; };
      const eligible = ctx.open.filter(newBusiness);
      return { eligible, affected: eligible.filter(d => RENEWAL_NAME.test(d.name ?? '')) };
    },
  },
  {
    id: 'PIPE-06', version: 1, area: 'pipeline', severity: 'medium', thresholds: { yellow: 0.1, red: 0.25 },
    title: 'Open deals stuck in their stage for more than twice that stage\'s usual time',
    finding: 'open deals are stuck in their stage',
    measure: (ctx) => {
      if (!ctx.periods.length) return { status: 'not_assessed', reason: 'No stage history in this snapshot, so time in stage cannot be measured.' };
      const eligible = ctx.open.filter(d => ctx.currentEntry.has(d.id) && ctx.medianByStage.has(ctx.currentEntry.get(d.id).stage_label));
      const affected = eligible.filter(d => {
        const p = ctx.currentEntry.get(d.id);
        const days = (ctx.now - p.entered) / DAY;
        return days >= 14 && days > 2 * ctx.medianByStage.get(p.stage_label);
      });
      return { eligible, affected, extra: { stage_medians_days: Object.fromEntries([...ctx.medianByStage].map(([k, v]) => [k, Math.round(v)])) } };
    },
  },
  {
    id: 'PIPE-07', version: 2, area: 'pipeline', severity: 'low', thresholds: { yellow: 0.6, red: 0.8 },
    title: 'One owner holds most of the quiet deals, well beyond their share of the pipeline',
    finding: 'quiet deals sit with one owner',
    measure: (ctx) => {
      if (ctx.touchCoverage < 0.5) return { status: 'not_assessed', reason: 'Depends on PIPE-01, which could not be assessed.' };
      // No open deal has an owner: there is no one the quiet deals could sit with (DQ-01 says it). GET-1778.
      if (!ctx.open.some(d => d.owner_id)) return { eligible: [], affected: [] };
      if (ctx.stale.length < 3) return { eligible: ctx.stale.length ? ctx.stale : [], affected: [] };
      const count = (xs) => xs.reduce((m, d) => m.set(d.owner_id ?? null, (m.get(d.owner_id ?? null) ?? 0) + 1), new Map());
      const staleBy = count(ctx.stale); const openBy = count(ctx.open);
      // The unowned are nobody's book (DQ-01 counts them): the concentration is judged among real owners.
      const owned = [...staleBy].filter(([o]) => o != null);
      if (!owned.length) return { eligible: [], affected: [] };
      const [owner, n] = owned.sort((a, b) => b[1] - a[1])[0];
      const shareOfStale = n / ctx.stale.length;
      const shareOfOpen = (openBy.get(owner) ?? 0) / ctx.open.length;
      const concentrated = shareOfStale >= 0.6 && shareOfStale - shareOfOpen >= 0.15;
      return {
        eligible: ctx.stale,
        affected: concentrated ? ctx.stale.filter(d => (d.owner_id ?? null) === owner) : [],
        extra: { owner_id: owner, share_of_stale: shareOfStale, share_of_open: shareOfOpen },
      };
    },
  },
  {
    id: 'PIPE-08', version: 1, area: 'pipeline', severity: 'medium', thresholds: { yellow: 0.1, red: 0.25 },
    title: 'Open deals whose close date moved twice or more',
    finding: 'open deals had their close date moved twice or more',
    measure: (ctx) => {
      if (!ctx.closeHistory) {
        return {
          status: 'not_assessed',
          reason: ctx.source === 'warehouse'
            ? 'Root holds no close-date history for these deals: the CRM sync may not carry property history for this portal.'
            : 'No close-date history in this snapshot, so moves cannot be counted. Send each deal\'s close date changes as close_date_history (the closedate property history), or sync the CRM to Root, which keeps it.',
        };
      }
      // Judged only where there is a history to judge: a deal with none is unknown, not steady.
      const eligible = ctx.open.filter(d => ctx.closeHistory.has(d.id));
      const movesOf = new Map(eligible.map(d => [d.id, closeDateMoves(ctx.closeHistory.get(d.id)).moves]));
      return { eligible, affected: eligible.filter(d => movesOf.get(d.id) >= CLOSE_DATE_SLIPPED_MIN_MOVES), extra: { min_moves: CLOSE_DATE_SLIPPED_MIN_MOVES } };
    },
  },
  {
    id: 'PIPE-09', version: 1, area: 'pipeline', severity: 'medium', thresholds: { yellow: 0.1, red: 0.25 },
    title: 'Open deals where the buyer\'s own stated timing is later than the CRM close date',
    finding: 'open deals have a buyer who stated a timing later than the close date',
    measure: (ctx) => {
      if (!ctx.buyerTiming) {
        return { status: 'not_assessed', reason: 'Needs what buyers said about timing on calls and in email, which a CRM snapshot does not carry. Root reads it once email and a note-taker are connected and the CRM is synced to Root.' };
      }
      const eligible = ctx.open.filter(d => dayOf(d.close_date) && ctx.buyerTiming.has(d.id));
      if (!ctx.buyerTiming.size || !eligible.length) {
        return { status: 'not_assessed', reason: 'No buyer has stated a dated timing on a call or in email for an open deal with a close date yet.' };
      }
      // Later means the buyer's timing starts after the close date: "Q1" against a close date in February is not later.
      // A day of slack: a CRM stores a close date as an instant, so in a portal east or west of UTC its calendar day
      // can read one off. Only a timing that starts after the day after the close date is later.
      const dayAfter = (v) => new Date(Date.parse(`${dayOf(v)}T00:00:00Z`) + DAY).toISOString().slice(0, 10);
      const later = eligible.filter(d => dayOf(ctx.buyerTiming.get(d.id).starts_on) > dayAfter(d.close_date));
      return {
        eligible, affected: later,
        extra: { later: later.slice(0, SAMPLE_CAP).map(d => { const b = ctx.buyerTiming.get(d.id); return { deal_id: d.id, close_date: dayOf(d.close_date), buyer_says: dayOf(b.starts_on), claim_id: b.claim_id ?? null }; }) },
      };
    },
  },
  {
    id: 'ACT-01', version: 1, area: 'activity', severity: 'high', thresholds: { yellow: 0.2, red: 0.5 },
    title: 'Open deals with no email, call or meeting linked to them',
    finding: 'open deals have no activity linked to them',
    measure: (ctx) => ({ eligible: ctx.open, affected: ctx.open.filter(d => !known(d.last_touch_at)) }),
  },
  {
    id: 'PROC-04', version: 1, area: 'process', severity: 'medium', thresholds: { yellow: 0.15, red: 0.35 },
    title: 'Won deals created within a day of closing, so logged at signature rather than worked in the CRM',
    finding: 'won deals were created within a day of closing',
    measure: (ctx) => {
      const eligible = ctx.deals.filter(d => isWon(d) && known(d.opened_at) && known(d.close_date) && withinMonths(d.close_date, 12, ctx.now));
      return { eligible, affected: eligible.filter(d => Math.abs(t(d.close_date) - t(d.opened_at)) <= DAY) };
    },
  },
  {
    id: 'DQ-01', version: 1, area: 'data_hygiene', severity: 'high', thresholds: { yellow: 0.02, red: 0.1 },
    title: 'Open deals with no owner',
    finding: 'open deals have no owner',
    measure: (ctx) => ({ eligible: ctx.open, affected: ctx.open.filter(d => !d.owner_id) }),
  },
  {
    id: 'DQ-02', version: 1, area: 'data_hygiene', severity: 'medium', thresholds: { yellow: 0.05, red: 0.15 },
    title: 'Open deals not linked to a company',
    finding: 'open deals are not linked to a company',
    measure: (ctx) => ({ eligible: ctx.open, affected: ctx.open.filter(d => !d.account_id) }),
  },
  {
    id: 'DQ-03', version: 1, area: 'data_hygiene', severity: 'medium', thresholds: { yellow: 0.02, red: 0.08 },
    title: 'Duplicate company candidates: more than one company on the same domain',
    finding: 'companies share a domain with another company (candidates, not confirmed duplicates)',
    measure: (ctx) => {
      const eligible = ctx.accounts.filter(a => normDomain(a.domain));
      const n = new Map();
      for (const a of eligible) n.set(normDomain(a.domain), (n.get(normDomain(a.domain)) ?? 0) + 1);
      return { eligible, affected: eligible.filter(a => n.get(normDomain(a.domain)) > 1) };
    },
  },
  {
    id: 'DQ-04', version: 1, area: 'data_hygiene', severity: 'low', thresholds: { yellow: 0.1, red: 0.3 },
    title: 'Companies with no name or no domain',
    finding: 'companies have no name or no domain',
    measure: (ctx) => ({ eligible: ctx.accounts, affected: ctx.accounts.filter(a => !a.name || !normDomain(a.domain)) }),
  },
  {
    id: 'DQ-05', version: 1, area: 'data_hygiene', severity: 'medium', thresholds: { yellow: 0.1, red: 0.25 },
    title: 'Companies with no owner',
    finding: 'companies have no owner',
    measure: (ctx) => ({ eligible: ctx.accounts, affected: ctx.accounts.filter(a => !a.owner_id) }),
  },
];

// ── the engine ──────────────────────────────────────────────────────────────

function ragFor(rate, { yellow, red }) {
  if (rate == null) return null;
  if (rate >= red) return 'red';
  if (rate >= yellow) return 'yellow';
  return 'green';
}

const sample = (r) => ({ id: r.id, name: r.name ?? null, ...(r.amount != null ? { amount: r.amount } : {}) });

/**
 * The register over the counts the user's agent sent (count mode, GET-1677). Each counted check is
 * scored here, against the same thresholds as records mode; the rest say not assessed with what would
 * assess them. Checks Root answers itself (the Brain's ICP) run as usual. One result per rule.
 */
export function runCounts(snapshot, { rules = RULES, now = Date.now() } = {}) {
  const own = runChecks({ icp: snapshot.icp, deals: [], accounts: [], stage_history: [] }, { rules: rules.filter(r => FROM_ROOT.has(r.id)), now });
  return rules.map((rule) => {
    if (FROM_ROOT.has(rule.id)) return own.find(r => r.id === rule.id);
    const head = { id: rule.id, version: rule.version, area: rule.area, severity: rule.severity, title: rule.title, thresholds: rule.thresholds };
    const c = snapshot.checks?.[rule.id];
    if (!c) {
      const why = NOT_COUNTABLE[rule.id];
      return { ...head, status: 'not_assessed', reason: why ? `Count mode cannot check this: it ${why}` : 'Not counted in this run.', eligible: null, affected: null, rate: null, rag: null, samples: [] };
    }
    // Quiet deals in count mode (GET-1778, GET-1826): the CRM's last-contacted date, or its created date for a
    // deal never contacted, against the workspace's quiet_after_days, as in records mode. As there, fewer than
    // half the open deals with a last-contacted date means quiet cannot be told from unrecorded; ACT-01's
    // counts say how many were never contacted.
    let extra;
    if (rule.id === 'PIPE-01') {
      const act = snapshot.checks?.['ACT-01'];
      const open = Number.isFinite(act?.eligible) ? act.eligible : ['PIPE-02', 'PIPE-03', 'DQ-01'].map(k => snapshot.checks?.[k]?.eligible).find(Number.isFinite);
      const contacted = Number.isFinite(act?.eligible) && Number.isFinite(act?.affected) ? act.eligible - act.affected : null;
      // A plan from before GET-1826 counted only contacted deals as eligible: zero of them is the same case.
      const known = contacted ?? (open > 0 && (c.eligible ?? 0) === 0 ? 0 : null);
      if (open > 0 && known != null && known / open < 0.5) {
        return { ...head, status: 'not_assessed', reason: `Only ${known} of ${open} open deals have a last contacted date in the CRM, so quiet cannot be told from unrecorded. Connect email, calendar or a note-taker, or log activity on the deals.`, eligible: null, affected: null, rate: null, rag: null, samples: [] };
      }
      const s = metricSettings(snapshot.metric_settings);
      extra = { threshold_days: s.quiet_after_days, threshold_basis: 'the workspace\'s quiet_after_days (brain/METRICS.md), read against the CRM\'s last contacted date, or its created date for a deal never contacted', definition: QUIET_DEAL_DEFINITION(s) };
    }
    if (!c.eligible) return { ...head, status: 'not_applicable', eligible: 0, affected: 0, rate: null, rag: null, samples: [] };
    const rate = c.affected / c.eligible;
    return {
      ...head, status: 'ok', eligible: c.eligible, affected: c.affected, rate, rag: ragFor(rate, rule.thresholds),
      finding: c.affected ? `${c.affected} of ${c.eligible} ${rule.finding}` : null,
      samples: (c.sample_ids ?? []).map(id => ({ id, name: null })),
      ...(extra ? { extra } : {}),
    };
  });
}

/** Run the register over a snapshot. One result per rule, in register order. */
export function runChecks(snapshot, { rules = RULES, now = Date.now() } = {}) {
  const ctx = contextFor(snapshot, now);
  return rules.map((rule) => {
    const head = { id: rule.id, version: rule.version, area: rule.area, severity: rule.severity, title: rule.title, thresholds: rule.thresholds };
    let m;
    try { m = rule.measure(ctx); } catch (e) {
      return { ...head, status: 'not_assessed', reason: `The check failed to run: ${e?.message ?? e}`, eligible: null, affected: null, rate: null, rag: null, samples: [] };
    }
    if (m.status === 'not_assessed') return { ...head, status: 'not_assessed', reason: m.reason, eligible: null, affected: null, rate: null, rag: null, samples: [] };
    const eligible = new Set(m.eligible.map(r => r.id)).size;
    const affectedRows = [...new Map(m.affected.map(r => [r.id, r])).values()];
    if (!eligible) return { ...head, status: 'not_applicable', eligible: 0, affected: 0, rate: null, rag: null, samples: [], ...(m.extra ? { extra: m.extra } : {}) };
    if (m.judge) {
      return { ...head, status: 'ok', eligible, affected: affectedRows.length, rate: null, rag: m.judge.rag, finding: m.judge.finding, samples: [], ...(m.extra ? { extra: m.extra } : {}) };
    }
    const rate = affectedRows.length / eligible;
    const samples = [...affectedRows].sort((a, b) => (Number(b.amount) || 0) - (Number(a.amount) || 0)).slice(0, SAMPLE_CAP).map(sample);
    return {
      ...head, status: 'ok', eligible, affected: affectedRows.length, rate, rag: ragFor(rate, rule.thresholds),
      finding: affectedRows.length ? `${affectedRows.length} of ${eligible} ${rule.finding}` : null,
      samples, ...(m.extra ? { extra: m.extra } : {}),
    };
  });
}

// Every area of the revenue system the audit scores (GET-1672), in the order the scorecard shows them.
// An area no check covers yet still gets its row, marked not checked, so silence never reads as
// health. The interview colours the areas only people can answer (interview.mjs).
export const AREAS = [
  { area: 'icp', label: 'Ideal customer profile' },
  { area: 'pipeline', label: 'Pipeline discipline' },
  { area: 'process', label: 'Sales process' },
  { area: 'data_hygiene', label: 'Data hygiene' },
  { area: 'activity', label: 'Activity capture' },
  { area: 'reporting', label: 'Reporting and forecast' },
  { area: 'renewals', label: 'Renewals and handoffs' },
  { area: 'ai', label: 'AI readiness' },
  { area: 'lead_flow', label: 'Lead flow and routing', not_checked: 'Speed to lead and routing are not checked yet.' },
  { area: 'outbound', label: 'Outbound', not_checked: 'Outbound campaigns are not checked yet.' },
  { area: 'arr', label: 'ARR and contracts', not_checked: 'ARR against billing is not checked yet.' },
];
const RAG_RANK = { green: 0, yellow: 1, red: 2 };

/**
 * One row per area. The colour is the worst assessed rule's; the headline is that rule's finding.
 * hygiene_score is a severity-weighted pass rate (high 3, medium 2, low 1) over assessed rules, shown
 * with its weights, never a sum of rates.
 */
export function scorecard(results) {
  return AREAS.map(({ area, label, not_checked }) => {
    const rows = results.filter(r => r.area === area);
    const assessed = rows.filter(r => r.status === 'ok');
    const worst = [...assessed].sort((a, b) => (RAG_RANK[b.rag] - RAG_RANK[a.rag]) || (WEIGHT[b.severity] - WEIGHT[a.severity]) || ((b.rate ?? 0) - (a.rate ?? 0)))[0] ?? null;
    const w = assessed.reduce((a, r) => a + WEIGHT[r.severity], 0);
    // A judged check (a comparison, not a defect rate) counts as passed when green, half when yellow.
    const pass = (r) => (r.rate != null ? 1 - r.rate : r.rag === 'green' ? 1 : r.rag === 'yellow' ? 0.5 : 0);
    const score = w ? Math.round((100 * assessed.reduce((a, r) => a + WEIGHT[r.severity] * pass(r), 0)) / w) : null;
    return {
      area, label,
      rag: worst?.rag ?? null,
      headline: worst && worst.rag !== 'green' && worst.finding ? worst.finding : (assessed.length ? 'Nothing found by the checks that could run.' : null),
      hygiene_score: score,
      score_weights: WEIGHT,
      checks: { assessed: assessed.length, not_assessed: rows.filter(r => r.status === 'not_assessed').length, not_applicable: rows.filter(r => r.status === 'not_applicable').length },
      ...(not_checked && !rows.length ? { not_checked } : {}),
    };
  });
}
