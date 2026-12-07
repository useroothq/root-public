// Learning from closed deals — the learned ICP scorer's half of record_closed_deals (GET-754
// slice 8, open source since GET-1722). lib/closedDealsRecord.mjs records the deals (links, won/lost, money) and
// hands the cohort here: contrastive lift (or, on a small cohort, winner signals) proposes signals,
// the open accounts are re-scored under the new model, and the closed-deal accounts are staked and
// resolved to their known outcome. See docs/icp-from-closed-deals.md, Step 5.
import { listSignals, icpSignals, upsertSignal, logScorecardRun, pipelineFeatures, scoreAndStake, rescoreOpenPredictions } from '@useroothq/core';
import { scoreLead, discoverSignals, isNonFeatureProp } from '@useroothq/core/features';

// Small-cohort fallback. Contrastive lift (discoverSignals) needs a real cohort
// (>=8 deals, >=4 each side) or it's statistically meaningless. With only a
// handful, propose the boolean/categorical features common to the WON accounts
// — down-weighted if they also show up among losers — as positive signals. An
// honest starting point the nightly lift discovery sharpens as more deals land.
const dslug = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40);
const featLabel = (feature, value) => {
  const f = String(feature).replace(/^signal\./, '').replace(/[._]/g, ' ').trim();
  const title = f.replace(/\b\w/g, c => c.toUpperCase());
  return typeof value === 'boolean' ? title : `${title}: ${String(value).replace(/_/g, ' ')}`;
};
function discoverWinnerSignals(episodes, existing) {
  const scored = new Set((existing || []).filter(s => s.active !== false).map(s => s.rule?.feature).filter(Boolean));
  const wonEps = episodes.filter(e => e.disposition === 'won');
  const lostEps = episodes.filter(e => e.disposition === 'lost');
  if (!wonEps.length) return [];
  const tally = new Map();
  const add = (eps, side) => { for (const e of eps) for (const [f, v] of Object.entries(e.features || {})) {
    if (v == null) continue;
    if (isNonFeatureProp(f)) continue;   // identity/metadata/vendor-id, never a signal
    const isBool = typeof v === 'boolean', isCat = typeof v === 'string' && v.length <= 40;
    if (!isBool && !isCat) continue;
    if (isBool && v === false) continue;
    const k = `${f}::${String(v)}`;
    const c = tally.get(k) || { feature: f, value: v, won: 0, lost: 0 };
    c[side]++; tally.set(k, c);
  }};
  add(wonEps, 'won'); add(lostEps, 'lost');
  const out = [];
  for (const c of tally.values()) {
    if (scored.has(c.feature)) continue;            // don't re-propose what we already score
    // metric-ok: a feature's frequency among won deals, an input to the contrastive learner, not a reported number
    const wonFrac = c.won / wonEps.length;
    if (c.won === 0 || wonFrac < 0.5) continue;     // must be common among winners
    const lostFrac = lostEps.length ? c.lost / lostEps.length : 0;
    const weight = lostFrac === 0 ? 6 : lostFrac < 0.5 ? 4 : 2;  // weaker if losers share it
    out.push({ feature: c.feature, value: c.value, won: c.won, wonFrac, lostFrac, weight });
  }
  out.sort((a, b) => (b.wonFrac - b.lostFrac) - (a.wonFrac - a.lostFrac));
  return out.slice(0, 5).map(d => ({
    action: 'add',
    signal: {
      key: `win_${dslug(d.feature)}${typeof d.value === 'string' ? '_' + dslug(d.value) : ''}`,
      label: featLabel(d.feature, d.value),
      weight: d.weight,
      rule: { feature: d.feature, op: '==', value: d.value },
    },
    note: `on ${d.won} of your ${wonEps.length} won deal${wonEps.length === 1 ? '' : 's'}`,
  }));
}


/**
 * Learn from a recorded closed-deal cohort. `episodes` are the deals' features with their
 * disposition; `companyDeals` / `personDeals` the accounts they landed on.
 * Returns { surfaced, mode, discovered }.
 */
// What an imported closed deal resolves its prediction to. The won revenue and the close moment ride
// along (GET-1680) so the ICP model sums each criterion's won revenue, once per deal.
export function importedOutcome(disposition, amount = null, closedAt = null) {
  const usd = Number(amount);
  return {
    disposition, score: disposition === 'won' ? 1 : 0, imported: true,
    revenue: disposition === 'won' && Number.isFinite(usd) && usd > 0 ? usd : null,
    ...(closedAt ? { decided_by: 'deal', decided_at: closedAt } : {}),
  };
}

export async function learnFromClosedDeals(supabase, workspaceId, { episodes, companyDeals, personDeals }) {
    const existing = await listSignals(supabase, workspaceId);
    // Prefer rigorous contrastive lift; fall back to winner-signal extraction
    // when the cohort is too small for it to mean anything.
    let proposals = discoverSignals(episodes, existing);
    let mode = 'lift';
    if (proposals.length === 0) { proposals = discoverWinnerSignals(episodes, existing); mode = 'winners'; }
    // The run the signals came from (GET-1819): a learned signal carries it (added_in), so saving the
    // written ICP again, which replaces the seed signals, keeps what the closed deals taught.
    const runId = proposals.length
      ? await logScorecardRun(supabase, workspaceId, {
        steps: proposals.length,
        signal_count: null,
        note: `closed deals (${mode}): ${proposals.map(p => p.signal.label).join('; ')}`.slice(0, 1000),
      }).catch(() => null)
      : null;
    for (const p of proposals) {
      await upsertSignal(supabase, workspaceId, {
        key: p.signal.key, label: p.signal.label, weight: p.signal.weight, rule: p.signal.rule,
        ...(runId ? { added_in: runId } : {}),
      }).catch(() => {});
    }

    // The signal set just changed — re-score every OPEN account in place so the
    // whole table reflects the new model (and builds a re-score trail), not just
    // the closed-deal accounts. Idempotent: no-ops when versions already match.
    let rescored = 0;
    try { rescored = (await rescoreOpenPredictions(supabase, workspaceId)).rescored; } catch { /* best-effort */ }

    // Slice 4 — surface the closed-deal COMPANIES in the analyzed table. Score
    // each with the just-updated signals, then resolve it to its known outcome
    // (resolution reads the deal_won/lost observation recorded during ingest).
    // Skip companies already scored so re-runs don't duplicate rows.
    const freshSignals = await listSignals(supabase, workspaceId);
    let surfaced = 0;
    for (const { companyId, disposition, hasContacts, amount, closedAt } of companyDeals) {
      try {
        if (hasContacts) continue;   // the linked person carries this deal, not a dup company row
        const { count } = await supabase.from('predictions')
          .select('id', { count: 'exact', head: true })
          .eq('workspace_id', workspaceId).eq('entity_id', companyId).eq('kind', 'icp_fit');
        if (count) continue;
        const staked = await scoreAndStake(supabase, workspaceId, companyId, freshSignals);
        if (!staked) continue;
        // We KNOW the outcome — it's an imported closed deal — so resolve the
        // prediction directly (the won/lost obs predates this late stake, so the
        // observation-based resolver wouldn't see it).
        await supabase.from('predictions').update({
          resolved_at: new Date().toISOString(),
          outcome_value: importedOutcome(disposition, amount, closedAt),
        }).eq('id', staked.prediction_id);
        surfaced++;
      } catch { /* best-effort */ }
    }

    // The linked PEOPLE are the real accounts — resolve each directly to the
    // deal's known outcome (don't rely on the event hook, which is fragile to
    // timing/dedup). Score them first if they have no prediction yet; skip
    // anyone already resolved so re-runs don't churn.
    for (const { personId, disposition, amount, closedAt } of personDeals) {
      try {
        const { data: ex } = await supabase.from('predictions')
          .select('id, resolved_at').eq('workspace_id', workspaceId).eq('entity_id', personId).eq('kind', 'icp_fit')
          .order('predicted_at', { ascending: false }).limit(1);
        if (ex?.[0]?.resolved_at) continue;          // already resolved — leave it
        let pid = ex?.[0]?.id;
        if (!pid) {
          const staked = await scoreAndStake(supabase, workspaceId, personId, freshSignals);
          pid = staked?.prediction_id;
        }
        if (!pid) {
          // Unenriched contact (no scoreable features) — scoreAndStake gated it,
          // but we KNOW this deal closed, so still record the account from
          // whatever claims/pipeline it has.
          const { data: cl } = await supabase.from('claims').select('property, value').eq('entity_id', personId).is('invalid_at', null);
          const feats = {}, snap = {};
          for (const c of cl || []) { feats[c.property] = c.value; snap[c.property] = { value: c.value, confidence: 1 }; }
          const { data: pa } = await supabase.from('observations').select('property, source, observed_at')
            .eq('entity_id', personId).eq('kind', 'event').like('property', 'interaction.%').order('observed_at', { ascending: true }).limit(500);
          for (const [k, v] of Object.entries(pipelineFeatures(pa || []))) { feats[k] = v; snap[k] = { value: v, confidence: 1 }; }
          const sr = scoreLead(feats, icpSignals(freshSignals));
          const { data: ins } = await supabase.from('predictions').insert({
            workspace_id: workspaceId, entity_id: personId, kind: 'icp_fit',
            predicted_value: { score: sr.score, fit: sr.score >= 70, reason: 'closed-deal import (unenriched)' },
            predicted_confidence: sr.score / 100, feature_snapshot: snap, model_version: 'imported',
          }).select('id').single();
          pid = ins?.id;
        }
        if (!pid) continue;
        await supabase.from('predictions').update({
          resolved_at: new Date().toISOString(),
          outcome_value: importedOutcome(disposition, amount, closedAt),
        }).eq('id', pid);
      } catch { /* best-effort */ }
    }

    return {
      surfaced,
      mode,
      discovered: proposals.map(p => ({ label: p.signal.label, weight: p.signal.weight, note: p.note })),
    };
}
