// The learned ICP model (GET-754 slice 8, open source since 2026-10-29): active scorecard signals with
// their lift, and the calibration gap, from resolved ICP-fit predictions. Moved here from the API's
// lib/icpModel.mjs (GET-1414) so the worker's daily brain loop reads it the same way the API does;
// the API keeps rendering it into the ICP file (renderIcpBlock) and re-exports these two.
import { listSignals, icpSignals, scoreTier, TIER_META } from '../db/scorecard.js';
import { scoreLead, modelVersion } from '../icp/scorecard.js';
import { latestIcpBacktest } from '../icp/icpBacktest.js';
import { isLearnableDisposition } from './outcomes.js';

// How good is the score (GET-1069)? Actual conversion per tier, from real won/lost
// only. already_decided (known before scoring, GET-1068) and no_opportunity are
// counted as left out, never as outcomes. One summary for the ICP file's block, the
// API and the ICP page, so all three say the same thing.
const TIERS = ['tier_1', 'tier_2', 'tier_3', 'not_icp'];
const MIN_GRADED = 20, MIN_WON = 5;

export function summarizeScoreQuality(rows) {
  const tiers = new Map(TIERS.map(t => [t, { tier: t, label: TIER_META[t]?.label ?? t, won: 0, lost: 0 }]));
  const graded = { won: 0, lost: 0 };
  const left_out = { already_decided: 0, no_opportunity: 0 };
  for (const p of rows || []) {
    if (!p.resolved_at) continue;
    const disp = p.outcome_value?.disposition;
    if (disp === 'already_decided' || disp === 'no_opportunity') { left_out[disp]++; continue; }
    if (!isLearnableDisposition(disp)) continue;
    const t = tiers.get(p.predicted_value?.tier ?? scoreTier(p.predicted_value?.score));
    if (!t) continue;
    t[disp]++;
    graded[disp]++;
  }
  const rate = (w, l) => (w + l ? Math.round((w / (w + l)) * 1000) / 1000 : null);
  const tierRows = [...tiers.values()].map(t => ({ ...t, rate: rate(t.won, t.lost) }));

  const sum = (keys) => tierRows.filter(t => keys.includes(t.tier)).reduce((a, t) => ({ won: a.won + t.won, lost: a.lost + t.lost }), { won: 0, lost: 0 });
  const fit = sum(['tier_1', 'tier_2']), rest = sum(['tier_3', 'not_icp']);
  const fitRate = rate(fit.won, fit.lost), restRate = rate(rest.won, rest.lost);
  let verdict;
  if (graded.won + graded.lost < MIN_GRADED || graded.won < MIN_WON) {
    verdict = { key: 'learning', text: `Only ${graded.won} won / ${graded.lost} lost graded so far, not enough to judge. The score is still your ICP.` };
  } else if (fitRate == null || restRate == null) {
    verdict = { key: 'learning', text: 'All graded deals fall on one side of the fit line, so there is nothing to compare yet. The score is still your ICP.' };
  } else {
    const ratio = restRate > 0 ? Math.round((fitRate / restRate) * 10) / 10 : null;
    if (ratio == null || ratio >= 1.5) verdict = { key: 'separates', ratio, text: `Fit accounts (Tier 1–2) convert ${ratio == null ? 'where the rest never do' : `${ratio}× as often as the rest`}. The score is doing its job.` };
    else if (ratio > 1.1) verdict = { key: 'weak', ratio, text: `Fit accounts convert only a little more often than the rest (${ratio}×). Sharpen the ICP.` };
    else verdict = { key: 'not_predictive', ratio, text: "Fit accounts don't convert more often than the rest yet. The ICP needs work." };
  }
  return { graded, left_out, tiers: tierRows, fit_rate: fitRate, rest_rate: restRate, verdict };
}

// Compute the learned scoring model: active signals enriched with lift + the
// calibration gap, from resolved ICP-fit predictions. Mirrors the lift/gap math
// the GTM Context page's substrate endpoint uses, kept self-contained here.
export async function computeIcpModel(supabase, workspaceId) {
  const signals = await listSignals(supabase, workspaceId, { activeOnly: true });
  if (!signals.length) {
    return { has_model: false, signals: [], calibration: null, model_version: null };
  }

  const { data: preds } = await supabase
    .from('predictions')
    .select('predicted_value, outcome_value, resolved_at, predicted_at, feature_snapshot')
    .eq('workspace_id', workspaceId)
    .eq('kind', 'icp_fit')
    .not('resolved_at', 'is', null)   // only resolved rows count below; don't spend the cap on open ones
    .order('predicted_at', { ascending: false })
    .limit(5000);
  const rows = preds || [];

  // ── Calibration gap: avg(outcome | scored >= 70) - avg(outcome | scored < 70).
  // A well-calibrated model scores the accounts that convert higher than the ones
  // that don't, so a large positive gap means the score is doing real work.
  const high = [], low = [];
  let won = 0, lost = 0;
  // ── Lift: winRate(signal fired) / winRate(not fired) across the decided cohort.
  const stat = new Map(signals.map(s => [s.key, { fires: 0, hits: 0, won_usd: 0, deals: new Set() }]));
  let decided = 0, wins = 0;
  // Won revenue (GET-1680): the outcome's revenue on a win, summed per criterion and in total. A deal
  // reaches every scored contact at its company, so one deal (same close moment, same value) counts once.
  let wonUsd = 0;
  const wonDeals = new Set();
  let unkeyed = 0;

  for (const p of rows) {
    if (!p.resolved_at) continue;
    const disp = p.outcome_value?.disposition;
    if (disp === 'already_decided') continue;   // known before scoring (GET-1068)
    const os = Number(p.outcome_value?.score);
    const ps = Number(p.predicted_value?.score);

    if (Number.isFinite(ps) && Number.isFinite(os)) (ps >= 70 ? high : low).push(os);

    // Decided cohort = won + qualified-lost; 'no_opportunity' is excluded so cold
    // touches can't poison the lift. Pre-disposition rows fall back to the score.
    let isWin;
    if (disp) {
      if (disp === 'won') { won++; isWin = true; }
      else if (!isLearnableDisposition(disp)) continue;   // no_opportunity, already_decided
      else { lost++; isWin = false; }
    } else {
      if (!Number.isFinite(os)) continue;
      isWin = os >= 0.5;
    }
    decided++;
    const revenue = isWin ? Number(p.outcome_value?.revenue) : NaN;
    const usd = Number.isFinite(revenue) && revenue > 0 ? revenue : 0;
    const dealKey = usd > 0 ? (p.outcome_value?.decided_at ? `${p.outcome_value.decided_at}|${usd}` : `row:${unkeyed++}`) : null;
    if (isWin) { wins++; if (dealKey && !wonDeals.has(dealKey)) { wonDeals.add(dealKey); wonUsd += usd; } }

    const snap = p.feature_snapshot || {};
    const features = {};
    for (const [k, v] of Object.entries(snap)) features[k] = v?.value;
    const { fired } = scoreLead(features, icpSignals(signals));
    for (const f of fired) {
      const st = stat.get(f.key);
      if (!st) continue;
      st.fires++;
      if (isWin) { st.hits++; if (dealKey && !st.deals.has(dealKey)) { st.deals.add(dealKey); st.won_usd += usd; } }
    }
  }

  const liftOf = (fires, hits) => {
    const notFired = decided - fires;
    const winsNotFired = wins - hits;
    if (fires < 3 || notFired < 1) return null;
    const wrFired = hits / fires;
    // metric-ok: one side of a lift ratio, a model statistic
    const wrNot = winsNotFired / notFired;
    if (wrNot <= 0) return null;
    return Math.round((wrFired / wrNot) * 10) / 10;
  };

  const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
  const aHigh = avg(high), aLow = avg(low);
  const gap = aHigh != null && aLow != null ? Math.round((aHigh - aLow) * 100) / 100 : null;

  const enriched = signals.map(s => {
    const st = stat.get(s.key) || { fires: 0, hits: 0, won_usd: 0 };
    return {
      key: s.key,
      label: s.label || s.key,
      weight: s.weight,
      rule: s.rule,
      // Where it came from (GET-1680): the written ICP (added_in null), the learning loop, or a person.
      added_in: s.added_in ?? null,
      manual: Boolean(s.manual),
      fires: st.fires,
      hits: st.hits,
      won_usd: st.won_usd,
      lift: liftOf(st.fires, st.hits),
    };
  });

  return {
    has_model: true,
    signals: enriched,
    calibration: { gap, resolved: decided, won, lost, won_usd: wonUsd },
    quality: summarizeScoreQuality(rows),
    // The newest backtest on closed deals (GET-1074), when the worker has run one.
    backtest: await latestIcpBacktest(supabase, workspaceId).catch(() => null),
    has_outcomes: decided > 0,
    model_version: modelVersion(signals),
  };
}
