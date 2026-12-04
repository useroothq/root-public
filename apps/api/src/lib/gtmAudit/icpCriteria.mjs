// The ICP's criteria, each judged by the closed deals, for the audit's ICP area (GET-1680).
//
// The audit's ICP checks say whether the written ICP and the market agree as a whole (won deals
// outside it, win rate inside against outside). This says which criterion is behind it: the learned
// ICP model's signals (core computeIcpModel), judged one at a time by core gtmBrain.icpCriteria. It is
// what the ICP review skill reads instead of counting deals itself, and the same judgement the nightly
// Brain loop proposes ICP changes from.

import { computeIcpModel, gtmBrain } from '@useroothq/core';

const DEFINITION = 'Each criterion of the ICP as the scorer reads it, judged by the decided deals it fired on: deals, won and lost are counts of those deals; lift is the win rate where it fired over the win rate where it did not (a model statistic, not a reported win rate). verdict: confirmed, holds, contradicted (the ICP rewards or excludes it and the deals disagree), new (not in the ICP, the deals say add it), too_few (under min_deals). call: must_have, nice_to_have, exclude, drop (lower or remove it), hypothesis.';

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
  const criteria = gtmBrain.icpCriteria(m.signals ?? [], { inText: (label) => Boolean(text) && gtmBrain.overlap(label, text) >= 0.6 });
  return {
    definition: DEFINITION,
    min_deals: gtmBrain.ICP_MIN_DEALS,
    decided: m.calibration?.resolved ?? 0,
    won: m.calibration?.won ?? 0,
    lost: m.calibration?.lost ?? 0,
    criteria,
  };
}
