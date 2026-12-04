// The ICP's criteria, each judged by the closed deals, for the audit's ICP area (GET-1680).
//
// The audit's ICP checks say whether the written ICP and the market agree as a whole (won deals
// outside it, win rate inside against outside). This says which criterion is behind it: the learned
// ICP model's signals (core computeIcpModel), judged one at a time by core gtmBrain.icpCriteria. It is
// what the ICP review skill reads instead of counting deals itself, and the same judgement the nightly
// Brain loop proposes ICP changes from.

import { computeIcpModel, gtmBrain, describeMetric } from '@useroothq/core';

const DEFINITION = 'Each criterion of the ICP as the scorer reads it, judged by the decided deals it fired on: deals, won and lost are counts of those deals; lift is the win rate where it fired over the win rate where it did not (a model statistic, not a reported win rate). win_rate_pct is the win rate over those decided deals (win_rate_decided); won_usd the won revenue it fired on, won_revenue_share_pct its share of all won revenue (won_revenue_share), null when the deals carry no value. verdict: confirmed, holds, contradicted (the ICP rewards or excludes it and the deals disagree), new (not in the ICP, the deals say add it), too_few (under min_deals). call: must_have, nice_to_have, exclude, drop (lower or remove it), hypothesis. change, what to do with it now: raise_weight, lower_weight, drop, add, add_disqualifier (a new hard disqualifier), make_disqualifier (a penalised criterion where losses concentrate becomes a hard disqualifier), keep.';

/** The written ICP's text, to tell a learned signal the text already names. */
async function icpText(supabase, workspaceId) {
  const { data } = await supabase.from('brain_items').select('body, status').eq('workspace_id', workspaceId).eq('key', 'icp');
  return (data ?? []).filter(r => r.status !== 'archived').map(r => r.body ?? '').join('\n');
}

/** -> { definition, min_deals, decided, won, lost, criteria } or { not_assessed } when there is no model. */
export async function loadIcpCriteria(supabase, workspaceId, { model = computeIcpModel } = {}) {
  const m = await model(supabase, workspaceId);
  if (!m?.has_model) return { not_assessed: 'No ICP scoring model yet: set the ICP in the GTM Brain first.' };
  const text = await icpText(supabase, workspaceId).catch(() => '');
  const wonUsd = m.calibration?.won_usd ?? null;
  const criteria = gtmBrain.icpCriteria(m.signals ?? [], { inText: (label) => Boolean(text) && gtmBrain.overlap(label, text) >= 0.6, totalWonUsd: wonUsd });
  return {
    definition: DEFINITION,
    min_deals: gtmBrain.ICP_MIN_DEALS,
    decided: m.calibration?.resolved ?? 0,
    won: m.calibration?.won ?? 0,
    lost: m.calibration?.lost ?? 0,
    won_usd: wonUsd,
    definitions: { win_rate_pct: describeMetric('win_rate_decided'), won_revenue_share_pct: describeMetric('won_revenue_share') },
    criteria,
  };
}
