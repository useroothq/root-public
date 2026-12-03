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

/** Below this many decided deals a criterion fired on, nothing is said about it. */
export const ICP_MIN_DEALS = 5;
// A criterion that wins this many times as often as the rest is confirmed (and a learned one is worth adding).
const CONFIRM = 1.5;
// At or under this, a criterion the ICP rewards is contradicted.
const CONTRADICT = 0.8;
// At or under this, a learned criterion the ICP does not mention is a bad-fit candidate.
const BAD_FIT = 0.6;

const originOf = (s) => (s?.manual ? 'manual' : s?.added_in ? 'learned' : s?.origin ?? 'icp');

/**
 * One row per criterion. `signals`: computeIcpModel's signals ({ key, label, weight, rule, fires, hits,
 * lift, added_in?, manual?, origin? }). `inText(label)`: whether the written ICP already says it (a
 * learned signal the text names is judged as part of the ICP). Rows the ICP neither holds nor needs
 * (a learned signal with no clear lift) are left out. Sorted: contradicted, new, confirmed, holds,
 * too few.
 */
export function icpCriteria(signals = [], { minDeals = ICP_MIN_DEALS, inText = () => false } = {}) {
  const rows = [];
  for (const s of signals ?? []) {
    if (!s?.label) continue;
    const origin = originOf(s);
    const inIcp = origin !== 'learned' || inText(s.label);
    const deals = Number(s.fires) || 0;
    const won = Number(s.hits) || 0;
    const lift = s.lift == null ? null : Number(s.lift);
    const weight = Number(s.weight) || 0;
    const disqualify = Boolean(s.rule?.disqualify);
    const base = { key: s.key ?? null, label: s.label, origin, in_icp: inIcp, weight, disqualify, deals, won, lost: deals - won, lift };

    if (deals < minDeals || lift == null) {
      if (inIcp) rows.push({ ...base, verdict: 'too_few', call: 'hypothesis', why: `Fired on ${deals} decided deal${deals === 1 ? '' : 's'}; ${minDeals} are needed to judge it.` });
      continue;
    }
    if (!inIcp) {
      if (lift >= CONFIRM) rows.push({ ...base, verdict: 'new', call: lift >= 2 ? 'must_have' : 'nice_to_have', why: `Not in the ICP, and wins ${lift}x as often as deals without it.` });
      else if (lift <= BAD_FIT) rows.push({ ...base, verdict: 'new', call: 'exclude', why: `Not in the ICP, and wins only ${lift}x as often as deals without it: a bad-fit sign.` });
      continue;
    }
    if (disqualify || weight < 0) {
      if (lift >= 1) rows.push({ ...base, verdict: 'contradicted', call: 'drop', why: `The ICP ${disqualify ? 'excludes' : 'penalises'} it, but it wins ${lift}x as often as deals without it.` });
      else rows.push({ ...base, verdict: 'confirmed', call: 'exclude', why: `Wins only ${lift}x as often as deals without it.` });
      continue;
    }
    if (lift >= CONFIRM) rows.push({ ...base, verdict: 'confirmed', call: 'must_have', why: `Wins ${lift}x as often as deals without it.` });
    else if (lift <= CONTRADICT && weight > 0) rows.push({ ...base, verdict: 'contradicted', call: 'drop', why: `The ICP rewards it, but it wins only ${lift}x as often as deals without it.` });
    else rows.push({ ...base, verdict: 'holds', call: 'nice_to_have', why: `Wins ${lift}x as often as deals without it: helps, but does not decide.` });
  }
  const order = { contradicted: 0, new: 1, confirmed: 2, holds: 3, too_few: 4 };
  return rows.sort((a, b) => (order[a.verdict] - order[b.verdict]) || (b.deals - a.deals));
}

const CALL_TEXT = { must_have: 'Must have', nice_to_have: 'Nice to have', exclude: 'Exclude', drop: 'Drop or lower it', hypothesis: 'Hypothesis' };
/** The call as a person reads it. Pure. */
export const icpCallText = (call) => CALL_TEXT[call] ?? call;
