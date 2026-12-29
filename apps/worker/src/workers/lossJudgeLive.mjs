// The loss judge the daily close records use (GET-1855): the live read's ask and model, and who we are,
// for a workspace that may read on our models now. Null turns it off for that workspace: LOSS_JUDGE=off,
// or a workspace out of credits or reading on its people's own plans (its runner, or
// backfillLossReasons --judge, judges those).

import { mayReadWorkspace } from '../lib/creditGate.mjs';
import { makeEngineV2Ask, engineV2Models, engineV2WhoWeAre } from '../signals/engineV2Live.mjs';

export async function lossJudgeFor(supabase, workspaceId) {
  if (String(process.env.LOSS_JUDGE ?? '').toLowerCase() === 'off') return null;
  const gate = await mayReadWorkspace(workspaceId).catch(() => ({ allowed: false }));
  if (gate?.allowed === false) return null;
  const us = await engineV2WhoWeAre(supabase, workspaceId);
  return { ask: makeEngineV2Ask(), model: engineV2Models().interpret, ourCompany: us.company, whatWeSell: us.sells };
}
