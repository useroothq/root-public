// GET /api/plan?workspaceId= (GET-1445): which plan the workspace is on: a level, the trial, or none,
// and what it includes each month. No prices: they are not public yet. Every plan has the whole
// product and unlimited teammates, so there are no limits to report.
import { Router } from 'express';
import { getSupabaseClient, resolvePlan, allowanceOf } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { ensureUserAndTeam } from '../../lib/auth.mjs';
import { isWorkspaceMember } from '../../lib/authz.mjs';
import { planName, NO_PLAN_ID } from '../../lib/plans.mjs';

/** The answer for a subscription row (null when the workspace's team has none). */
export function planAnswer(subscription, now = Date.now()) {
  const resolved = resolvePlan(subscription, now);
  const { usageUsd, credits } = allowanceOf(resolved);
  const planId = resolved.planId ?? NO_PLAN_ID;
  return {
    planId,
    kind: resolved.kind,
    name: planName(planId),
    includedUsageUsd: usageUsd,
    includedCredits: credits,
    trial: resolved.kind === 'trial' ? { endsAt: resolved.endsAt, ended: resolved.ended } : null,
  };
}

export const planRouter = Router();

planRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const db = getSupabaseClient();
    const workspaceId = String(req.query.workspaceId ?? '');
    if (!workspaceId) return res.status(400).json({ error: 'workspace_required' });
    const { user } = await ensureUserAndTeam(req.user);
    if (!user || !(await isWorkspaceMember(db, workspaceId, user.id))) return res.status(404).json({ error: 'not_found' });
    const { data: ws } = await db.from('workspaces').select('team_id').eq('id', workspaceId).maybeSingle();
    const { data: sub } = ws?.team_id
      ? await db.from('subscriptions').select('*').eq('team_id', ws.team_id).maybeSingle()
      : { data: null };
    return res.json(planAnswer(sub ?? null));
  } catch (err) {
    console.error('[GET /api/plan]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});
