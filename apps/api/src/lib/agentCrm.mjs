// The CRM the user's own agent read (GET-1777).
//
// Root does not need the CRM synced to it: the GTM audit takes the deals and companies the agent read
// through its own connector (records mode, gtmAudit/agentSnapshot.mjs) and keeps them in
// gtm_audit_snapshots. Win/loss and the forecast read that same kept snapshot when Root holds no CRM
// deals of its own, so one read through the connector gives the audit, the roadmap, win/loss and the
// forecast. Root's own deals always win: this is the fallback, never a second source beside them.
//
// What a snapshot can carry is records and dates only (no calls, no emails), so:
//   - win/loss gives the closed cohort, its win rate and the CRM's own lost reasons (the rep's
//     account), never a cause from evidence;
//   - the forecast weighs each open deal by the CRM's own stage probability (or, without one, the
//     snapshot's decided win rate) and counts it inside the period only when its CRM close date is.
// Every number goes through the metrics registry or the forecast's own simulation, as the synced
// versions do.

import { winRate, winRateDecided, outcomeCounts, monthsBefore, pipelineCoverage, periodBounds, targetFor, learnCoverage, pipelineCreated } from '@useroothq/core';
import { resolvePeriod, simulateForecast, FORECAST_MODEL_VERSION } from '@useroothq/core/features';
import { repCause } from './winLoss.mjs';
import { commitSplitFor } from './forecastReading.mjs';
import { snapshotDealChangesSince } from './forecastChanges.mjs';
import { pickBuyerTiming, timingIsLater, slipWithoutProgress, dayOf } from './dealTiming.mjs';

const DAY = 86_400_000;
export const SNAPSHOT_SOURCE = 'agent_connector';
const MIN_CLOSED = 20; // the same floor the synced win/loss report keeps

const sum = (xs) => xs.filter(Number.isFinite).reduce((a, b) => a + b, 0);
const share = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : null);
const time = (iso) => (iso ? Date.parse(iso) : NaN);
const isWon = (d) => d.stage === 'closed_won';
const isLost = (d) => d.stage === 'closed_lost';
const isNoDecision = (d) => d.stage === 'disqualified';
const isClosed = (d) => isWon(d) || isLost(d) || isNoDecision(d);
const isOpen = (d) => !d.archived && !isClosed(d) && d.stage !== 'churned';
const outcomeOf = (d) => (isWon(d) ? 'won' : isLost(d) ? 'lost' : 'no_decision');

/** The deals' currency: one code when they agree, else the codes. Amounts are never converted. */
function currencyOf(deals) {
  const codes = [...new Set(deals.map(d => d.currency).filter(Boolean).map(c => String(c).toUpperCase()))].sort();
  return { currency: codes.length === 1 ? codes[0] : null, codes };
}
const currencyCaveats = ({ codes }) => (codes.length > 1
  ? [`The deals are in several currencies (${codes.join(', ')}) and amounts are never converted: every total here adds them as they are. Read by_currency, and say so.`]
  : codes.length === 1 && codes[0] !== 'USD' ? [`Amounts are in ${codes[0]} as the CRM holds them, not converted: the *_usd fields carry ${codes[0]}.`] : []);

/** The newest records-mode snapshot the agent sent (never a count-mode one: it has no records), or null. */
export async function latestRecordsSnapshot(supabase, workspaceId) {
  try {
    const { data, error } = await supabase.from('gtm_audit_snapshots').select('id, taken_at, snapshot')
      .eq('workspace_id', workspaceId).eq('source', SNAPSHOT_SOURCE)
      .order('taken_at', { ascending: false }).limit(1);
    const row = data?.[0];
    if (error || !Array.isArray(row?.snapshot?.deals) || !row.snapshot.deals.length) return null;
    return { ...row.snapshot, kept_snapshot_id: row.id, kept_at: row.taken_at };
  } catch {
    return null;
  }
}

/** The newest records-mode snapshot the agent sent at or before `atIso` (GET-1750), or null. */
export async function recordsSnapshotAtOrBefore(supabase, workspaceId, atIso) {
  try {
    const { data, error } = await supabase.from('gtm_audit_snapshots').select('id, taken_at, snapshot')
      .eq('workspace_id', workspaceId).eq('source', SNAPSHOT_SOURCE).lte('taken_at', atIso)
      .order('taken_at', { ascending: false }).limit(5);
    if (error) return null;
    // A count-mode snapshot carries no records: take the newest one that does.
    const row = (data ?? []).find(r => Array.isArray(r?.snapshot?.deals) && r.snapshot.deals.length);
    return row ? { ...row.snapshot, kept_snapshot_id: row.id, kept_at: row.taken_at } : null;
  } catch {
    return null;
  }
}

export const SYNCED_SOURCE = 'crm_sync';

function sourceBlock(snapshot) {
  if (snapshot.source === SYNCED_SOURCE) {
    return { source: SYNCED_SOURCE, synced: { as_of: snapshot.as_of ?? null, deals: snapshot.deals?.length ?? 0 } };
  }
  return {
    source: SNAPSHOT_SOURCE,
    snapshot: { as_of: snapshot.as_of ?? null, kept_snapshot_id: snapshot.kept_snapshot_id ?? null, deals: snapshot.deals?.length ?? 0 },
  };
}

/**
 * Win/loss from the snapshot. Pure. The same envelope as the synced report (headline, taxonomy,
 * rep_stated, supports, provenance), with only what records can carry.
 */
export function winLossFromSnapshot(snapshot, { months = 6, settings = undefined, now = Date.now() } = {}) {
  // Calendar months (the metrics registry's window), the window the audit's checks read too (GET-1778).
  const from = monthsBefore(now, months);
  const closed = (snapshot.deals ?? []).filter(d => !d.archived && isClosed(d))
    .filter(d => { const t = time(d.close_date); return Number.isFinite(t) && t >= from && t <= now; })
    .map(d => ({ ...d, outcome: outcomeOf(d) }));
  const won = closed.filter(d => d.outcome === 'won'), lost = closed.filter(d => d.outcome === 'lost');
  const nod = closed.filter(d => d.outcome === 'no_decision');
  const value = (xs) => sum(xs.map(d => Number(d.amount))) || null;
  const money = currencyOf(closed);
  const headline = {
    won: won.length, lost: lost.length, no_decision: nod.length,
    won_value_usd: value(won), lost_value_usd: value(lost), no_decision_value_usd: value(nod),
    currency: money.currency,
    win_rate_pct: winRate(outcomeCounts(closed), settings).value_pct,
  };

  // The CRM's own reason, mapped onto the synced report's cause keys: the rep's account, never the cause.
  const reasons = lost.filter(d => d.lost_reason).map(d => ({ d, key: repCause(d.lost_reason), words: d.lost_reason }));
  const tally = new Map();
  for (const r of reasons) {
    const t = tally.get(r.key) ?? { deals: 0, value: 0, examples: [] };
    t.deals += 1; t.value += Number(r.d.amount) || 0;
    if (t.examples.length < 3 && !t.examples.includes(r.words)) t.examples.push(r.words);
    tally.set(r.key, t);
  }
  const rep_stated = {
    deals_with_reason: reasons.length,
    deals_without_reason: lost.length - reasons.length,
    causes: [...tally.entries()].map(([key, t]) => ({ key, deals: t.deals, value_usd: t.value || null, share_pct: share(t.deals, reasons.length), examples: t.examples }))
      .sort((a, b) => b.deals - a.deals),
    conflicts: [],
  };

  const enough = closed.length >= MIN_CLOSED;
  const supports = {
    report: enough && closed.length > 0, headline: closed.length > 0, taxonomy: false, objections: false, competitors: false,
    traces: false, paths: false, rep_stated: reasons.length > 0, values_in_usd: closed.some(d => Number(d.amount) > 0),
  };
  return {
    window: { from: new Date(from).toISOString(), to: new Date(now).toISOString(), months },
    crm: 'your CRM, read by your own agent',
    ...sourceBlock(snapshot),
    headline,
    deals: closed.map(d => ({ id: d.id, name: d.name, outcome: d.outcome, amount: d.amount, close_date: d.close_date, opened_at: d.opened_at, lost_reason: d.lost_reason ?? null, owner_id: d.owner_id ?? null })),
    taxonomy: { additive: false, causes: [], unclassified: null },
    rep_stated,
    objections: [], competitors: [], traces: {}, paths: null,
    supports,
    provenance: {
      observed: 'the closed deals your own agent read from the CRM: outcome, amount, close date and the lost reason picked in the CRM',
      derived: 'the closed cohort in the window, its win rate and the share of each stated reason',
      inferred: 'nothing',
      caveats: [
        'From the CRM snapshot your own agent sent, not a CRM synced to Root: as complete as what the agent read, as of its as_of date.',
        'No calls or emails are in a CRM snapshot, so there is no cause from evidence: the lost reasons are what reps picked in the CRM. Present them as their account, a Hunch, never as the proven cause. Connect a note-taker and email to find the real reasons.',
        ...currencyCaveats(money),
        'Read by the connector that sent it, so it holds the deals that connector could see.',
        ...(closed.length && !enough ? [`Only ${closed.length} closed deals in this window, below the ${MIN_CLOSED} a pattern needs: give the deals one by one, not themes.`] : []),
        ...(closed.length ? [] : ['No closed deals in this window, so there is no win/loss cohort to read.']),
        ...(lost.length && reasons.length < lost.length ? [`${lost.length - reasons.length} of ${lost.length} lost deals have no lost reason in the CRM.`] : []),
      ],
    },
  };
}

/** A probability in 0..1 from the CRM's stage probability, or null. */
const prob = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Math.min(1, Math.max(0, Number(v))));

/**
 * The forecast from the snapshot. Pure. The same function forecasts a CRM synced to Root (GET-1787): give it the
 * synced deals as a snapshot with `source: 'crm_sync'` (syncedForecast.mjs) and `changes` from the CRM's dated
 * history, so both paths weigh the same deals the same way. expected = sum over open deals with an amount of
 * amount x P(win) x P(close inside the period); P(win) is the CRM's own stage probability, or the
 * snapshot's decided win rate over the last 12 months when the deal has none; P(close) is 1 when the
 * CRM close date falls between now and the period's end, else 0. A deal whose close date has passed
 * is listed under past_due and never counted. The band is the same simulation the synced forecast runs.
 */
export function forecastFromSnapshot(snapshot, { period = {}, now = Date.now(), commit = null, since = null, changes = null } = {}) {
  const synced = snapshot.source === SYNCED_SOURCE;
  const p = resolvePeriod(period, new Date(now));
  const end = p.end.getTime();
  const all = (snapshot.deals ?? []).filter(d => !d.archived);
  const yearAgo = monthsBefore(now, 12);
  const decided = all.filter(d => (isWon(d) || isLost(d)) && time(d.close_date) >= yearAgo)
    .map(d => ({ outcome: outcomeOf(d) }));
  // Past due means before today (UTC): a deal closing today still counts today.
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const prior = winRateDecided(outcomeCounts(decided));
  const open = all.filter(isOpen);
  const caveat = (amount, close) => [amount == null ? 'no amount on this deal' : null, !Number.isFinite(close) ? 'no close date on this deal' : null].filter(Boolean).join('; ') || null;
  const money = currencyOf(open);

  // The evidence on each deal's timing (GET-342, GET-343), when the snapshot carries it: the close-date history
  // and stage history (a synced CRM, or an agent snapshot that sent them) and the dated timings buyers stated
  // (a synced CRM with calls and email). Absent means unknown, never steady.
  const byDeal = (xs) => {
    const m = new Map();
    for (const x of xs ?? []) { if (!m.has(x.deal_id)) m.set(x.deal_id, []); m.get(x.deal_id).push(x); }
    return m;
  };
  const hasCloseHistory = Array.isArray(snapshot.close_date_history) && snapshot.close_date_history.length > 0;
  const hasTiming = Array.isArray(snapshot.buyer_timing);
  const closeHist = byDeal(snapshot.close_date_history), stageHist = byDeal(snapshot.stage_history);
  const timingOf = hasTiming ? pickBuyerTiming(snapshot.buyer_timing, new Map(open.map(d => [d.id, d.opened_at ?? null]))) : new Map();
  const periodEndDay = new Date(end).toISOString().slice(0, 10);

  const rows = open.map(d => {
    const crmP = prob(d.stage_probability);
    const pWin = crmP ?? prior.share ?? null;
    const close = time(d.close_date);
    const pastDue = Number.isFinite(close) && close < today;
    const pClose = Number.isFinite(close) && !pastDue ? (close <= end ? 1 : 0) : 0;
    const amount = d.amount == null ? null : Number(d.amount);
    const contribution = amount != null && pWin != null ? amount * pWin * pClose : 0;
    const slip = hasCloseHistory ? slipWithoutProgress(closeHist.get(d.id) ?? [], stageHist.get(d.id) ?? []) : { moves: null, slipping_without_progress: null };
    // A deal with no history in a snapshot that has some never moved its close date.
    if (hasCloseHistory && slip.moves == null) { slip.moves = 0; slip.slipping_without_progress = false; }
    const said = timingOf.get(d.id);
    const buyerTiming = said ? {
      starts_on: dayOf(said.starts_on), said_at: said.said_at ?? null, claim_id: said.claim_id ?? null,
      later_than_close: timingIsLater(d.close_date, said.starts_on), after_period: dayOf(said.starts_on) > periodEndDay,
    } : null;
    return {
      id: d.id, name: d.name, stage: d.stage_label ?? d.stage, amount, close_date: d.close_date, owner_id: d.owner_id ?? null,
      p_win: pWin, p_win_basis: crmP != null ? 'crm_stage_probability' : (prior.share != null ? (synced ? 'crm_win_rate' : 'snapshot_win_rate') : 'none'),
      p_close: pClose, contribution: Math.round(contribution), past_due: pastDue, currency: d.currency ?? null,
      // The rep's own call and next step, as the CRM holds them (GET-1749).
      forecast_category: d.forecast_category ?? null, next_step: d.next_step ?? null, next_step_at: d.next_step_at ?? null,
      close_date_moves: slip.moves, slipping_without_progress: slip.slipping_without_progress, buyer_timing: buyerTiming,
      ...(caveat(amount, close) ? { caveat: caveat(amount, close) } : {}),
    };
  });
  const band = simulateForecast(rows.filter(r => r.amount != null && r.p_win != null && r.p_close > 0)
    .map(r => ({ amount: r.amount, probability: r.p_win * r.p_close })));
  const expected = Math.round(sum(rows.map(r => r.amount != null && r.p_win != null ? r.amount * r.p_win * r.p_close : NaN)));
  const withCrmP = rows.filter(r => r.p_win_basis === 'crm_stage_probability').length;
  // The same sum with what the buyer said: a deal whose buyer's own timing starts after the period cannot close
  // inside it, so it leaves. Nothing else changes: a slipping close date is flagged, never discounted by a
  // factor Root cannot justify.
  const counted = rows.filter(r => !r.past_due);
  const brief = (r) => ({ id: r.id, name: r.name, amount: r.amount, close_date: r.close_date, forecast_category: r.forecast_category });
  const afterPeriod = counted.filter(r => r.buyer_timing?.after_period && r.p_close > 0);
  const evidence = {
    expected: Math.round(sum(rows.map(r => r.amount != null && r.p_win != null ? r.amount * r.p_win * (r.buyer_timing?.after_period ? 0 : r.p_close) : NaN))),
    timing_after_period: afterPeriod.map(r => ({ ...brief(r), buyer_says: r.buyer_timing.starts_on, said_at: r.buyer_timing.said_at, claim_id: r.buyer_timing.claim_id })),
    timing_later_than_close: counted.filter(r => r.buyer_timing?.later_than_close).map(r => ({ ...brief(r), buyer_says: r.buyer_timing.starts_on, said_at: r.buyer_timing.said_at, claim_id: r.buyer_timing.claim_id })),
    slipping_without_progress: counted.filter(r => r.slipping_without_progress).map(r => ({ ...brief(r), close_date_moves: r.close_date_moves })),
    supports: { buyer_timing: hasTiming, close_date_history: hasCloseHistory },
    definition: 'evidence.expected is expected with one change: a deal whose buyer\'s own stated timing starts after the period ends counts 0, because the buyer said it will not close inside it. timing_later_than_close lists every deal whose buyer\'s timing starts after the day after its CRM close date. slipping_without_progress lists deals whose close date moved twice or more while the stage never changed after the first move; they are flagged, not discounted. Every row is evidence for a person to weigh, never a correction to the CRM. supports false means Root could not read that evidence: unknown, not none.',
  };

  return {
    period: { start: p.start.toISOString(), end: p.end.toISOString(), label: p.label, days_remaining: Math.max(0, Math.round((end - now) / DAY)), calendar: 'calendar' },
    ...sourceBlock(snapshot),
    currency: money.currency ?? '$',
    ...(money.codes.length > 1 ? { by_currency: Object.fromEntries(money.codes.map(c => {
      const xs = rows.filter(r => String(r.currency ?? '').toUpperCase() === c);
      return [c, { open_pipeline: Math.round(sum(xs.map(r => r.amount ?? NaN))), expected: Math.round(sum(xs.map(r => r.amount != null && r.p_win != null ? r.amount * r.p_win * r.p_close : NaN))) }];
    })) } : {}),
    expected,
    band: { p10: band.p10, p50: band.p50, p90: band.p90, concentration: band.concentration },
    evidence,
    open_pipeline: Math.round(sum(rows.map(r => r.amount ?? NaN))),
    deal_count: rows.length,
    missing_amount_count: rows.filter(r => r.amount == null).length,
    basis: withCrmP === rows.length && rows.length ? 'crm_stage_probability' : withCrmP ? 'mixed' : (synced ? 'crm_win_rate' : 'snapshot_win_rate'),
    win_prior: { ...prior, window: synced ? 'deals decided in the last 12 months of the synced CRM' : 'deals decided in the last 12 months of the snapshot' },
    model_version: `${FORECAST_MODEL_VERSION}+${synced ? 'crm' : 'snapshot'}`,
    definition: `expected = sum over open deals of amount x P(win) x P(closes inside the period). From ${synced ? 'the CRM synced to Root' : 'a CRM snapshot'}: P(win) is the CRM's own stage probability (else the ${synced ? 'CRM' : 'snapshot'}'s decided win rate over 12 months) and P(close) is 1 when the CRM close date falls inside the period. The band is the 10th to 90th percentile of a simulation. A deal with no amount is listed in missing_amount_count, never counted as 0; a deal past its close date is listed in past_due, never counted.`,
    rows_are: synced ? 'deals from the CRM synced to Root, as the CRM holds them' : 'deals from your CRM, read by your own agent (no CRM is synced to Root)',
    // Root holds CRM deals: false would send the route to the agent's snapshot (GET-1777).
    ...(synced ? { crm_deals: true } : {}),
    deals: rows.filter(r => !r.past_due).sort((a, b) => b.contribution - a.contribution),
    past_due: rows.filter(r => r.past_due).map(r => ({ id: r.id, name: r.name, amount: r.amount, close_date: r.close_date, stage: r.stage })),
    since_last_snapshot: null,
    // The commit split (GET-1750): any deal in the snapshot, open or not, by its CRM amount.
    ...(commit ? { commit_split: commitSplitFor(commit, (id) => {
      const d = all.find(x => x.id === id);
      return d ? { amount: d.amount == null ? null : Number(d.amount), currency: d.currency ?? null } : undefined;
    }) } : {}),
    // What changed since a date (GET-1750): from the CRM's dated history when synced, else against the snapshot
    // the agent sent at or before it.
    ...(changes ? { changes_since: changes } : since ? { changes_since: snapshotDealChangesSince(since.snapshot, snapshot, { since: since.date, period: { start: p.start.toISOString(), end: p.end.toISOString() } }) } : {}),
    provenance: {
      caveats: [
        synced
          ? 'From the CRM synced to Root, as of its last sync. The rows are the CRM\'s open deals; an account with activity and no CRM deal is not a row.'
          : 'From the CRM snapshot your own agent sent, not a CRM synced to Root: as current as its as_of date. Send a fresh one (metrics { kind: "audit", snapshot }) before a forecast call.',
        ...(withCrmP < rows.length ? [synced
          ? `${rows.length - withCrmP} of ${rows.length} open deals carry no stage probability from the CRM yet, so they take the CRM's decided win rate${prior.value_pct != null ? ` (${prior.value_pct}% of ${prior.denominator} decided deals)` : ''}. Root reads each deal's stage probability when the sync next reads that deal.`
          : `${rows.length - withCrmP} of ${rows.length} open deals carry no stage probability from the CRM, so they take the snapshot's decided win rate${prior.value_pct != null ? ` (${prior.value_pct}% of ${prior.denominator} decided deals)` : ''}. Send stage_probability (HubSpot: the pipeline stage's probability) to weigh them by stage.`] : []),
        ...(rows.some(r => r.past_due) ? [`${rows.filter(r => r.past_due).length} open deals are past their close date: listed in past_due, never counted. Ask the owner for a real date.`] : []),
        synced
          ? 'The close date is the CRM\'s, taken as written.'
          : 'The close date is the CRM\'s, taken as written: there are no calls or emails in a snapshot to judge timing against.',
        ...currencyCaveats(money),
        ...(synced ? (snapshot.caveats ?? []) : ['Read by the connector that sent it, so it holds the deals that connector could see.']),
        ...(evidence.timing_after_period.length ? [`${evidence.timing_after_period.length} deal(s) have a buyer who said their timing starts after this period: evidence.expected leaves them out, expected does not. Show both, and ask the owner which is right.`] : []),
      ],
    },
  };
}

/** A target confirmed longer ago than this is flagged: plans move, and an old number reads as current. */
const TARGET_STALE_DAYS = 90;

/**
 * Pipeline against the period's target (GET-1930), from CRM deals: a synced CRM's or the snapshot the
 * user's own agent sent. The arithmetic is the registry's pipelineCoverage; this only picks the deals.
 *   won in the period    won deals with a close date inside the period
 *   open in the period   open deals with a close date from today (or the period start, if later) to its end
 *   win rate             the headline win rate over the last 12 months, with the workspace's setting
 */
export function coverageFromSnapshot(snapshot, { period, targets, settings = undefined, now = Date.now() } = {}) {
  const b = periodBounds(period);
  const start = Date.parse(b.start), end = Date.parse(b.end);
  const today = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const all = (snapshot?.deals ?? []).filter(d => !d.archived);
  const amt = (d) => { const v = Number(d.amount); return d.amount != null && Number.isFinite(v) && v > 0 ? v : null; };
  const inRange = (d, from, to) => { const t = time(d.close_date); return Number.isFinite(t) && t >= from && t <= to; };

  const wonInPeriod = all.filter(d => isWon(d) && inRange(d, start, end));
  const yearAgo = monthsBefore(now, 12);
  const decided = all.filter(d => isClosed(d) && inRange(d, yearAgo, now)).map(d => ({ outcome: outcomeOf(d) }));
  const wr = winRate(outcomeCounts(decided), settings);
  const open = all.filter(isOpen);
  const inPeriod = open.filter(d => inRange(d, Math.max(today, start), end));
  const pastDue = open.filter(d => Number.isFinite(time(d.close_date)) && time(d.close_date) < today);

  const row = targetFor(targets, period);
  // The coverage this team has needed, learned from its past quarters (or months) in the CRM history.
  const kind = /-Q\d$/i.test(String(period)) ? 'quarter' : 'month';
  const learned = learnCoverage({ deals: all, stage_history: snapshot?.stage_history ?? [], close_date_history: snapshot?.close_date_history ?? [], kind, now });
  // Validate currencies strictly across the exact monetary deals that contribute to THIS coverage
  // calculation: current-period won/open deals PLUS the exact deals learnCoverage actually pooled
  // (learned.currencies). Unrelated future deals and ancient amountless churned deals never poison
  // valid coverage, while any mixed or mismatched current/historical contributor always flags (GET-1937).
  const periodMonetary = [...wonInPeriod, ...inPeriod].filter((d) => amt(d) != null);
  const periodCodes = currencyOf(periodMonetary).codes;
  const learnedCodes = learned?.currencies ?? [];
  const usedCodes = [...new Set([...periodCodes, ...learnedCodes])].sort();
  const money = { currency: usedCodes.length === 1 ? usedCodes[0] : null, codes: usedCodes };
  const targetCurrency = row?.currency ? String(row.currency).toUpperCase() : null;
  const hasMixedCurrencies = usedCodes.length > 1;
  const currencyMismatch = Boolean(
    row && targetCurrency && usedCodes.length > 0 && (hasMixedCurrencies || usedCodes[0] !== targetCurrency),
  );
  const openMoney = currencyOf(inPeriod.filter(d => amt(d) != null));
  const openMixed = openMoney.codes.length > 1;
  const rawCov = pipelineCoverage({
    target_usd: currencyMismatch ? null : (row?.target_usd ?? null),
    won_usd: sum(wonInPeriod.map(amt)),
    open_in_period_usd: openMixed ? 0 : sum(inPeriod.map(amt)),
    win_rate: wr,
    learned: hasMixedCurrencies ? null : learned,
  });
  const covBase = openMixed ? { ...rawCov, open_pipeline_usd: null } : rawCov;
  const cov = currencyMismatch
    ? { ...covBase, status: 'currency_mismatch', ask: undefined }
    : covBase;
  // Pipeline created in the period so far (deals opened in it), core's pipelineCreated (GET-1930).
  // Validate each monetary cohort independently (open, created, pastDue, wonInPeriod) so mixed currencies
  // are never silently summed (GET-1937).
  const createdHere = all.filter(d => { const t = time(d.opened_at); return Number.isFinite(t) && t >= start && t <= Math.min(end, now); });
  const createdMoney = currencyOf(createdHere.filter(d => amt(d) != null));
  const createdMixed = createdMoney.codes.length > 1;
  const created = pipelineCreated(
    createdHere.map(d => ({ value_usd: createdMixed ? null : amt(d), outcome: isWon(d) ? 'won' : isOpen(d) ? 'open' : outcomeOf(d) })),
  );
  const wonMoney = currencyOf(wonInPeriod.filter(d => amt(d) != null));
  const wonMixed = wonMoney.codes.length > 1;
  const pastDueMoney = currencyOf(pastDue.filter(d => amt(d) != null));
  const pastDueMixed = pastDueMoney.codes.length > 1;
  const mixedPastCreated = (learned.periods ?? []).filter(p => Array.isArray(p.created_currencies) && p.created_currencies.length > 1);

  const singleNonUsdCaveat = money.codes.length === 1 && money.codes[0] !== 'USD'
    ? [`Amounts are in ${money.codes[0]} as the CRM holds them, not converted: the *_usd fields carry ${money.codes[0]}.`]
    : [];
  const caveats = [...cov.caveats, ...singleNonUsdCaveat];
  if (currencyMismatch) {
    const dealDesc = hasMixedCurrencies ? `multiple currencies (${money.codes.join(', ')})` : money.codes[0];
    caveats.unshift(`The target for ${period} is in ${targetCurrency} while CRM deals are in ${dealDesc}: target coverage and gap are withheld until currencies match.`);
  }
  if (openMixed) {
    caveats.push(`Open deals closing in ${period} are in multiple currencies (${openMoney.codes.join(', ')}) and are never converted: open_pipeline_usd is withheld.`);
  }
  if (createdMixed) {
    caveats.push(`Deals created in ${period} are in multiple currencies (${createdMoney.codes.join(', ')}) and are never converted: in_period_so_far_usd is withheld.`);
  }
  if (pastDueMixed) {
    caveats.push(`Past-due open deals are in multiple currencies (${pastDueMoney.codes.join(', ')}) and are never converted: past_due.amount_usd is withheld.`);
  }
  if (mixedPastCreated.length) {
    caveats.push(`Historical pipeline created in ${mixedPastCreated.map(p => p.id).join(', ')} mixes currencies and is withheld per period.`);
  }
  if (cov.basis === 'history' && today > start && learned.created_in_period_share_pct > 0) {
    const days = Math.floor((today - start) / DAY);
    caveats.push(`The coverage needed is measured from each past ${kind}'s first day, where ${learned.created_in_period_share_pct}% of wins came from deals created during the ${kind}. ${days} days in, fewer new deals have time to be created and close, so read the required pipeline as a floor.`);
  }
  if (row?.confirmed_on) {
    const age = Math.floor((today - Date.parse(row.confirmed_on)) / DAY);
    if (age > TARGET_STALE_DAYS) caveats.push(`The target was confirmed ${age} days ago (${row.confirmed_on}). Check it still stands before acting on the gap.`);
  } else if (row) caveats.push('The target has no confirmed date. Check it still stands before acting on the gap.');
  if (pastDue.length) caveats.push(`${pastDue.length} open deal${pastDue.length === 1 ? ' is' : 's are'} past the close date in the CRM and left out of the pipeline. Fix the dates and they count.`);
  const noAmount = inPeriod.filter(d => amt(d) == null).length;
  if (noAmount) caveats.push(`${noAmount} open deal${noAmount === 1 ? '' : 's'} closing in the period ${noAmount === 1 ? 'has' : 'have'} no amount and add nothing to the pipeline.`);

  return {
    ok: true,
    period: { id: period, start: b.start, end: b.end },
    target: row ? { ...row } : null,
    won_in_period_usd: wonMixed ? null : Math.round(sum(wonInPeriod.map(amt))),
    ...cov,
    pipeline_created: { in_period_so_far_usd: createdMixed ? null : (created.created_usd ?? 0), deals: created.deals, by_outcome: created.by_outcome,
      past_periods: (learned.periods ?? []).map(p => ({ id: p.id, pipeline_created_usd: p.pipeline_created_usd, deals_created: p.deals_created, won_total_usd: p.won_total_usd })),
      definition: created.definition },
    deals: {
      open_in_period: inPeriod.length,
      open_in_period_without_amount: noAmount,
      past_due: { deals: pastDue.length, amount_usd: pastDueMixed ? null : Math.round(sum(pastDue.map(amt))) },
      no_close_date: open.filter(d => !Number.isFinite(time(d.close_date))).length,
    },
    caveats,
    provenance: { source: snapshot?.source ?? null, ...(snapshot?.truncated ? { truncated: snapshot.truncated } : {}) },
  };
}
