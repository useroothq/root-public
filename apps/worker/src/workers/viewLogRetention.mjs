// Retention for the Views log (GET-1220).
//
// view_log keeps 180 days. prune_view_log() (migration 2026_11_08_view_log.sql) deletes in bounded
// batches so one call never runs into the statement timeout; this loops until a batch comes back
// short. Daily, off-peak. Before the migration is applied it does nothing and says so once.

import { getSupabaseClient } from '@useroothq/core';

export const RETAIN_DAYS = 180;
const BATCH = 20_000;
// A runaway guard: 50 batches is a million rows, far more than a day's worth.
const MAX_BATCHES = 50;

const isMissing = (e) => /42P01|42883|PGRST20[2-5]|does not exist|Could not find the/i
  .test(`${e?.message ?? e} ${e?.code ?? ''}`);

export async function runViewLogRetention({ supabase = getSupabaseClient(), retainDays = RETAIN_DAYS } = {}) {
  let deleted = 0;
  for (let i = 0; i < MAX_BATCHES; i++) {
    const { data, error } = await supabase.rpc('prune_view_log', { p_retain_days: retainDays, p_batch: BATCH });
    if (error) {
      if (isMissing(error)) return { deleted, skipped: 'not_migrated' };
      throw new Error(`prune_view_log: ${error.message}`);
    }
    const n = Number(data ?? 0);
    deleted += n;
    if (n < BATCH) break;
  }
  if (deleted) console.log('[VIEW_LOG] pruned %d rows older than %d days', deleted, retainDays);
  return { deleted };
}
