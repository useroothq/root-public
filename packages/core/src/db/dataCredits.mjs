// Data credits spent by work that runs in core (GET-1446): signals on a tracked account, charged
// once per account per month (CREDIT_COSTS.account_signals). The api's own lookups record theirs
// through apps/api/src/lib/meters.mjs spendDataCredits; both write data_credit_usage, which the
// credit meter reads. Idempotent on `ref`; never throws.

import { CREDIT_COSTS } from '../meters.mjs';

const month = (now) => new Date(now).toISOString().slice(0, 7);

/** Charge this month's signals for each account (once per account per month). → how many were new. */
export async function chargeAccountSignals(supabase, workspaceId, entityIds, now = Date.now()) {
  const ids = [...new Set((entityIds ?? []).filter(Boolean))];
  if (!supabase || !workspaceId || !ids.length) return 0;
  let charged = 0;
  for (const id of ids) {
    try {
      const { error } = await supabase.from('data_credit_usage').insert({
        workspace_id: workspaceId, category: 'signals', credits: CREDIT_COSTS.account_signals,
        reason: 'account_signals', ref: `signals:${id}:${month(now)}`,
      });
      if (!error) charged++;
      else if (error.code !== '23505' && error.code !== '42P01' && error.code !== 'PGRST205') console.warn('[data-credits] signals charge failed:', error.message);
    } catch (e) {
      console.warn('[data-credits] signals charge threw:', e?.message || e);
    }
  }
  return charged;
}
