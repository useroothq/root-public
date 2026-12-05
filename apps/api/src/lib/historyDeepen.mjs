// THE DEEPER PASS ON UPGRADE (GET-1796).
//
// How far back history is read is the plan's (@useroothq/core backfillWindow.mjs): the trial and
// Starter 90 days, Team 180. Nobody picks it. When a team moves up, the days between the old window
// and the new one are read for them, on us: the Stripe webhook calls deepenHistoryOnUpgrade after
// it writes the new plan.
//
// - Only a workspace whose history read already started gets one. A workspace that never read its
//   history reads the new window when it does; there is nothing to deepen.
// - A workspace that reads on its own plan (the runner) deepens by itself: ensureReading sees the
//   wanted days rise and reads the rest (runner.mjs historyReadDue). It is skipped here.
// - Idempotent: a webhook replay, or created and updated for the same change, finds the deeper
//   job already written (state.deepen.to_days >= the new window) and writes nothing.
// - The job reads the whole new window past the history watermark (the worker's `deepen` flag);
//   what the first read already filed is skipped by external id.
// Never throws: a missed deepen must not fail the webhook that bills the plan.
import { backfillDaysForSubscription, loadReading } from '@useroothq/core';
import { enqueueWorkspaceHistoryBackfill } from './historyBackfill.mjs';

/** Did this workspace's own (founder's) history read ever start? */
async function historyReadStarted(supabase, workspaceId) {
  const { data } = await supabase.from('contact_enrichment_jobs').select('job_id')
    .eq('workspace_id', workspaceId)
    .is('state->>owner_user_id', null)
    .not('state->>started_at', 'is', null)
    .limit(1);
  return (data ?? []).length > 0;
}

/** Is a deeper pass to at least `days` already written for this workspace? */
async function deepenWritten(supabase, workspaceId, days) {
  const { data } = await supabase.from('contact_enrichment_jobs').select('job_id, state')
    .eq('workspace_id', workspaceId)
    .not('state->>deepen', 'is', null);
  return (data ?? []).some((j) => Number(j.state?.deepen?.to_days) >= days);
}

async function readsOnOwnPlan(supabase, workspaceId) {
  try {
    const { reading } = await loadReading(supabase, workspaceId);
    return reading?.mode === 'own_plan';
  } catch {
    return false;
  }
}

/**
 * After a plan change: queue the deeper read for each of the team's workspaces whose window grew.
 * `prevSub` is the subscription row before the change (null for none), `newPlanId` the plan now.
 * Returns the job ids written.
 */
export async function deepenHistoryOnUpgrade(supabase, teamId, { prevSub = null, newPlanId, enqueue = enqueueWorkspaceHistoryBackfill } = {}) {
  const written = [];
  try {
    if (!teamId || !newPlanId) return written;
    const fromDays = backfillDaysForSubscription(prevSub);
    // Through resolvePlan, so an old plan id lands on its level the way the rest of billing reads it.
    const toDays = backfillDaysForSubscription({ plan_id: newPlanId, status: 'active' });
    if (!(toDays > fromDays)) return written;

    const { data: workspaces } = await supabase.from('workspaces').select('id').eq('team_id', teamId);
    for (const { id: workspaceId } of workspaces ?? []) {
      try {
        if (!(await historyReadStarted(supabase, workspaceId))) continue;
        if (await readsOnOwnPlan(supabase, workspaceId)) continue;
        if (await deepenWritten(supabase, workspaceId, toDays)) continue;
        const jobId = await enqueue(supabase, workspaceId, {
          reason: 'plan_upgrade',
          windowDays: toDays,
          deepen: { from_days: fromDays, to_days: toDays, plan_id: newPlanId },
        });
        if (jobId) written.push(jobId);
        console.log(`[HISTORY_DEEPEN] ws=${workspaceId} ${fromDays} -> ${toDays} days: ${jobId ? `job ${jobId}` : 'nothing to read'}`);
      } catch (err) {
        console.error(`[HISTORY_DEEPEN] ws=${workspaceId} non-fatal:`, err?.message || err);
      }
    }
  } catch (err) {
    console.error('[HISTORY_DEEPEN] non-fatal:', err?.message || err);
  }
  return written;
}
