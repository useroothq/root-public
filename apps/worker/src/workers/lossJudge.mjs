// Judge one lost deal's reason from the facts already filed (GET-1848, GET-1855), the worker side: load the
// deal's buyer facts, skip when the judgment on file was made by this version over these same facts, else
// ask (a majority of JUDGE_VOTES) and file the verdict as the deal's LOSS_JUDGE_PROPERTY claim.
//
// Used by the close records (a newly lost deal, or one judged by an older version) and by
// backfillLossReasons --judge. The prompt, the checks and the vote are core's engineV2/lossJudge.mjs.

import {
  assertClaims, isOurSide, statedReasonFromClaim, LOSS_REASON_STATED_PREFIX,
  judgeFacts, judgeFactsHash, judgeLoss, lossJudgeFact, lossJudgeCurrent, LOSS_JUDGE_PROPERTY,
} from '@useroothq/core';

const must = ({ data, error }) => { if (error) throw new Error(error.message ?? String(error)); return data ?? []; };

/**
 * The deal's buyer facts as the judge reads them, and their hash. outcome: { deal_id, entity_id (the
 * account), closed_at }. toEvidence: closeRecords' evidenceFromClaim. ours: { names, ids }.
 */
export async function loadJudgeFacts(sb, ws, outcome, { toEvidence, ours = { names: [], ids: [] } }) {
  const roster = must(await sb.from('relationships').select('from_entity_id').eq('workspace_id', ws).eq('type', 'stakeholder_of').eq('to_entity_id', outcome.deal_id));
  const ids = [...new Set([outcome.entity_id, outcome.deal_id, ...roster.map(r => r.from_entity_id)].filter(Boolean))];
  const claimRows = must(await sb.from('claims').select('id, entity_id, value, valid_from, computed_at, supporting_observation_ids')
    .eq('workspace_id', ws).is('invalid_at', null).in('entity_id', ids).like('property', 'note.%').is('value->metadata->>side', null).limit(4000));
  // The per-conversation reads (GET-1847), never the judge's own earlier answer.
  const statedRows = must(await sb.from('claims').select('id, value').eq('workspace_id', ws).eq('entity_id', outcome.deal_id)
    .is('invalid_at', null).like('property', `${LOSS_REASON_STATED_PREFIX}%`).neq('property', LOSS_JUDGE_PROPERTY).limit(200));
  const set = { names: ours.names ?? [], ids: ours.ids instanceof Set ? ours.ids : new Set(ours.ids ?? []) };
  const facts = judgeFacts({
    claims: claimRows.map(c => toEvidence(c, new Set())),
    stated: statedRows.map(statedReasonFromClaim).filter(Boolean),
    closedAt: outcome.closed_at, isOurs: (c) => isOurSide(c, set),
  });
  return { facts, hash: judgeFactsHash(facts) };
}

/**
 * Judge one deal. Returns { status: 'current' | 'no_facts' | 'judged', value?, facts?, answer? }. 'current'
 * when the claim on file was made by this version over these facts (nothing asked) unless `force`. With
 * `apply`, files the value. Throws when the ask or the write fails.
 */
export async function judgeOneDeal(sb, ws, outcome, { ask, model, toEvidence, ours, name = null, competitorNames = [], ourCompany, whatWeSell, apply = true, force = false, votes, prior = undefined }) {
  const { facts, hash } = await loadJudgeFacts(sb, ws, outcome, { toEvidence, ours });
  if (prior === undefined) {
    prior = must(await sb.from('claims').select('value').eq('workspace_id', ws).eq('entity_id', outcome.deal_id)
      .eq('property', LOSS_JUDGE_PROPERTY).is('invalid_at', null).limit(1))[0]?.value ?? null;
  }
  if (!force && lossJudgeCurrent(prior, hash)) return { status: 'current', value: prior, facts };
  if (!facts.length) return { status: 'no_facts', facts };
  const deal = { deal_id: outcome.deal_id, outcome: outcome.outcome, closed_at: outcome.closed_at, name };
  const { verdict, answer } = await judgeLoss({ ask, model, deal, facts, competitorNames, ourCompany, whatWeSell, votes });
  const value = lossJudgeFact(verdict, { deal, factCount: facts.length, factsHash: hash, model });
  if (apply) await assertClaims(sb, ws, outcome.deal_id, { values: { [LOSS_JUDGE_PROPERTY]: value } });
  return { status: 'judged', value, facts, answer };
}
