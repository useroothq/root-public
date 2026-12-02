// What a workflow run costs (GET-1446): its estimate before it goes live, and a cap on each run.
//
// Every model call a run makes is in llm_usage under request_id `automation-run:<run id>…`, so a
// run's cost is the sum of its rows (apps/api/src/lib/automationCredits.mjs reads the same rows for
// History). Usage is that cost at list price (USAGE_MARKUP). A run on the owner's own Claude or Codex
// costs nothing and is never capped.
//
//   estimate  the average of the last ESTIMATE_RUNS finished runs, else AI_STEP_ESTIMATE_USD per AI step
//   cap       agent_routines.run_cap_usd, else five times the estimate, at least MIN_RUN_CAP_USD ($2)
//
// The cap is checked between steps (automationRun.mjs): a run past it stops with `run_cap_reached`
// before its next step, so one run can overshoot by at most one step's calls.

import { usageUsdFromCost, estimateRunUsageUsd, runCapUsd } from '../meters.mjs';

export const ESTIMATE_RUNS = 10;
/** Steps that call a model. */
export const AI_STEP_TYPES = new Set(['agent', 'pick_posts', '__followup_draft']);

/** How many steps of a workflow call a model. Pure. */
export function aiStepCount(automation) {
  const steps = Array.isArray(automation?.steps) ? automation.steps : [];
  const n = steps.filter((s) => AI_STEP_TYPES.has(s?.type)).length;
  // The oldest kind (a prompt and no steps) is one AI step.
  return n || (!steps.length && automation?.prompt ? 1 : 0);
}

/** A run's model cost so far, in dollars (not usage). Fails to 0. */
export async function runCostUsd(supabase, workspaceId, runId) {
  if (!supabase || !runId) return 0;
  try {
    const { data, error } = await supabase.from('llm_usage').select('cost_usd, model')
      .eq('workspace_id', workspaceId).like('request_id', `automation-run:${runId}%`).limit(5000);
    if (error) return 0;
    return (data ?? []).filter((r) => r.model !== 'own-model').reduce((a, r) => a + (Number(r.cost_usd) || 0), 0);
  } catch { return 0; }
}

/** A run's usage so far, at list price. */
export async function runSpentUsd(supabase, workspaceId, runId) {
  return usageUsdFromCost(await runCostUsd(supabase, workspaceId, runId));
}

/**
 * A workflow's estimate per run and its cap: { estimateUsd, capUsd, basis: 'history' | 'steps', runs }.
 * `basis` says whether it comes from its own last runs or from its AI steps.
 */
export async function workflowEstimate(supabase, workspaceId, automation) {
  const past = [];
  if (supabase && automation?.id) {
    try {
      const { data: runs } = await supabase.from('agent_routine_runs').select('id')
        .eq('workspace_id', workspaceId).eq('routine_id', automation.id).eq('status', 'ok')
        .order('started_at', { ascending: false }).limit(ESTIMATE_RUNS);
      // A run that spent nothing (own plan, or its AI step skipped) says nothing about what one costs.
      for (const r of runs ?? []) { const c = await runCostUsd(supabase, workspaceId, r.id); if (c > 0) past.push(c); }
    } catch { /* an estimate from the steps alone */ }
  }
  const estimateUsd = estimateRunUsageUsd({ pastRunCostsUsd: past, aiSteps: aiStepCount(automation) });
  return { estimateUsd, capUsd: runCapUsd({ capUsd: automation?.run_cap_usd }, estimateUsd), basis: past.length ? 'history' : 'steps', runs: past.length };
}
