// The worker's side of Free (GET-1869): a workspace on Free (its Team trial ended, its plan ended, or
// it never had one) gets none of Root's paid processing, so every pull asks here. Remembered for a few
// minutes so a sweep over many connections costs one read a workspace. Fails open, like the credit
// gate: a lookup glitch must not stop a paying workspace's sync. Self-host has no trial.
import { onFreePlan } from '@useroothq/core';
import { isSelfHosted } from './hosted.mjs';

const TTL_MS = 5 * 60_000;
const memo = new Map();

export async function workspaceTrialLapsed(supabase, workspaceId, { fresh = false } = {}) {
  if (!workspaceId || isSelfHosted()) return false;
  const hit = memo.get(workspaceId);
  if (!fresh && hit && Date.now() - hit.at < TTL_MS) return hit.lapsed;
  try {
    const { data: ws, error: wsErr } = await supabase.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
    // A workspace we cannot place in a team is not judged here (fails open, like a glitch).
    if (wsErr || !ws?.team_id) return false;
    const { data: sub, error } = await supabase.from('subscriptions').select('status, plan_id, trial_ends_at, current_period_end, stripe_subscription_id, is_comp').eq('team_id', ws.team_id).maybeSingle();
    if (error) return false;
    const lapsed = onFreePlan(sub);
    memo.set(workspaceId, { lapsed, at: Date.now() });
    return lapsed;
  } catch {
    return false;
  }
}

/** The connections a sweep may read: everything but a Free workspace's. */
export async function withoutLapsedTrials(supabase, connections) {
  const kept = [];
  for (const c of connections ?? []) {
    if (!(await workspaceTrialLapsed(supabase, c.workspace_id ?? c.workspaceId))) kept.push(c);
  }
  return kept;
}

export class TrialEnded extends Error {
  constructor() { super('trial ended'); this.name = 'TrialEnded'; }
}
