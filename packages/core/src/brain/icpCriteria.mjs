// Every ICP criterion judged by the closed deals (GET-1680).
//
// The written ICP becomes scorecard signals (seed-origin, added_in null); the learning loop adds the
// signals closed deals taught it (added_in set); a person can add one by hand (manual). For each,
// computeIcpModel (services/icpModel.mjs) counts how many decided deals it fired on, how many of those
// were won, and its lift: the win rate where it fired over the win rate where it did not (a model
// statistic, not a reported win rate).
//
// This turns that into one line per criterion, the way a RevOps lead reads an ICP: is it confirmed,
// does it merely hold, do the deals contradict it, or are there too few deals to say; and the call
// that follows (Must have, Nice to have, Exclude, drop it, or still a hypothesis). The nightly Brain
// loop proposes changes from it (learn.mjs icpProposals) and the audit serves it, so an agent never
// counts these itself. Pure.
//
// Each row carries its evidence (GET-1680): won and lost counts, the win rate over those decided deals
// (win_rate_decided, a comparison between groups) and the won revenue it fired on with its share of all
// won revenue (won_revenue_share), both from the metrics registry. And the change it leads to, one
// criterion at a time: raise or lower its weight, drop it, add it, make it a hard disqualifier, or keep it.

import { winRateDecided, wonRevenueShare } from '../metrics/index.mjs';

/** Below this many decided deals a criterion fired on, nothing is said about it. */
export const ICP_MIN_DEALS = 5;
// A criterion that wins this many times as often as the rest is confirmed (and a learned one is worth adding).
const CONFIRM = 1.5;
// At or under this, a criterion the ICP rewards is contradicted.
const CONTRADICT = 0.8;
// At or under this, a learned criterion the ICP does not mention is a bad-fit candidate.
const BAD_FIT = 0.6;

// A penalised criterion that wins this rarely is where losses concentrate: make it a hard disqualifier.
const DISQUALIFY = BAD_FIT;
// A contradicted criterion that wins this rarely is dropped, not only weighed down.
const DROP = 0.5;
// A confirmed criterion is raised only when its weight sits under this share of the ICP's typical
// (median) rewarded weight: within the usual spread it is kept, so the nightly loop does not propose
// a raise for half the criteria every night.
const RAISE_UNDER = 0.6;

const originOf = (s) => (s?.manual ? 'manual' : s?.added_in ? 'learned' : s?.origin ?? 'icp');

/**
 * One row per criterion. `signals`: computeIcpModel's signals ({ key, label, weight, rule, fires, hits,
 * lift, added_in?, manual?, origin? }). `inText(label)`: whether the written ICP already says it (a
 * learned signal the text names is judged as part of the ICP). Rows the ICP neither holds nor needs
 * (a learned signal with no clear lift) are left out. Sorted: contradicted, new, confirmed, holds,
 * too few.
 */
export function icpCriteria(signals = [], { minDeals = ICP_MIN_DEALS, inText = () => false, totalWonUsd = null } = {}) {
  const rows = [];
  const usd = (v) => (v == null || !Number.isFinite(Number(v)) ? null : Number(v));
  const total = usd(totalWonUsd);
  // The typical weight of what the ICP rewards: a confirmed criterion weighted well under it is raised.
  const rewarded = (signals ?? []).filter(s => s?.label && !s.rule?.disqualify && Number(s.weight) > 0 && (originOf(s) !== 'learned' || inText(s.label))).map(s => Number(s.weight)).sort((a, b) => a - b);
  const typical = rewarded.length ? (rewarded.length % 2 ? rewarded[rewarded.length >> 1] : (rewarded[rewarded.length / 2 - 1] + rewarded[rewarded.length / 2]) / 2) : null;
  for (const s of signals ?? []) {
    if (!s?.label) continue;
    const origin = originOf(s);
    const inIcp = origin !== 'learned' || inText(s.label);
    const deals = Number(s.fires) || 0;
    const won = Number(s.hits) || 0;
    const lift = s.lift == null ? null : Number(s.lift);
    const weight = Number(s.weight) || 0;
    const disqualify = Boolean(s.rule?.disqualify);
    const wonUsd = usd(s.won_usd);
    const base = {
      key: s.key ?? null, label: s.label, origin, in_icp: inIcp, weight, disqualify, deals, won, lost: deals - won, lift,
      win_rate_pct: winRateDecided({ won, lost: deals - won }).value_pct,
      won_usd: wonUsd,
      won_revenue_share_pct: wonUsd != null && total ? wonRevenueShare({ part_usd: wonUsd, total_usd: total }).value_pct : null,
    };

    if (deals < minDeals || lift == null) {
      if (inIcp) rows.push({ ...base, verdict: 'too_few', call: 'hypothesis', change: 'keep', why: `Fired on ${deals} decided deal${deals === 1 ? '' : 's'}; ${minDeals} are needed to judge it.` });
      continue;
    }
    if (!inIcp) {
      if (lift >= CONFIRM) rows.push({ ...base, verdict: 'new', call: lift >= 2 ? 'must_have' : 'nice_to_have', change: 'add', why: `Not in the ICP, and wins ${lift}x as often as deals without it.` });
      else if (lift <= BAD_FIT) rows.push({ ...base, verdict: 'new', call: 'exclude', change: 'add_disqualifier', why: `Not in the ICP, and wins only ${lift}x as often as deals without it: a bad-fit sign.` });
      continue;
    }
    if (disqualify || weight < 0) {
      if (lift >= 1) rows.push({ ...base, verdict: 'contradicted', call: 'drop', change: 'drop', why: `The ICP ${disqualify ? 'excludes' : 'penalises'} it, but it wins ${lift}x as often as deals without it.` });
      else rows.push({ ...base, verdict: 'confirmed', call: 'exclude', change: !disqualify && lift <= DISQUALIFY ? 'make_disqualifier' : 'keep', why: `Wins only ${lift}x as often as deals without it.` });
      continue;
    }
    if (lift >= CONFIRM) rows.push({ ...base, verdict: 'confirmed', call: 'must_have', change: typical != null && weight < typical * RAISE_UNDER ? 'raise_weight' : 'keep', why: `Wins ${lift}x as often as deals without it.` });
    else if (lift <= CONTRADICT && weight > 0) rows.push({ ...base, verdict: 'contradicted', call: 'drop', change: lift <= DROP ? 'drop' : 'lower_weight', why: `The ICP rewards it, but it wins only ${lift}x as often as deals without it.` });
    else rows.push({ ...base, verdict: 'holds', call: 'nice_to_have', change: 'keep', why: `Wins ${lift}x as often as deals without it: helps, but does not decide.` });
  }
  const order = { contradicted: 0, new: 1, confirmed: 2, holds: 3, too_few: 4 };
  return rows.sort((a, b) => (order[a.verdict] - order[b.verdict]) || (b.deals - a.deals));
}

const CALL_TEXT = { must_have: 'Must have', nice_to_have: 'Nice to have', exclude: 'Exclude', drop: 'Drop or lower it', hypothesis: 'Hypothesis' };
/** The call as a person reads it. Pure. */
export const icpCallText = (call) => CALL_TEXT[call] ?? call;

const CHANGE_TEXT = { raise_weight: 'Raise the weight', lower_weight: 'Lower the weight', drop: 'Drop', add: 'Add', add_disqualifier: 'Make it a hard disqualifier', make_disqualifier: 'Make it a hard disqualifier', keep: 'Keep' };
/** The change as a person reads it. Pure. */
export const icpChangeText = (change) => CHANGE_TEXT[change] ?? change;
