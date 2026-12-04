// /api/slack/targets and /api/slack/test (GET-771): what an automation's Slack step can post to,
// and a test message from the step's panel, so "it posts" is seen before the automation runs.
import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember } from '../../lib/authz.mjs';
import { slackTargets, postAutomationSlack } from '../../lib/automationSlack.mjs';

export const slackTargetsRouter = Router();

async function member(req, res, workspaceId) {
  if (!workspaceId) { res.status(400).json({ error: 'workspaceId_required' }); return false; }
  if (!(await isWorkspaceMember(getSupabaseClient(), workspaceId, req.internalUserId))) { res.status(403).json({ error: 'forbidden' }); return false; }
  return true;
}

// GET /api/slack/targets?workspaceId= → { connected, team: { id, name, icon } | null, channels: [{ id, name, private, member }], people: [{ id, name, email }] }
slackTargetsRouter.get('/targets', verifySupabaseAuth, async (req, res) => {
  try {
    if (!(await member(req, res, req.query.workspaceId))) return;
    return res.json(await slackTargets({ supabase: getSupabaseClient(), workspaceId: req.query.workspaceId }));
  } catch (err) {
    console.error('[GET /api/slack/targets]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /api/slack/test { workspaceId, channel_id? | user_id?, text? } → { ok } | { ok: false, reason }
slackTargetsRouter.post('/test', verifySupabaseAuth, async (req, res) => {
  try {
    const b = req.body ?? {};
    if (!(await member(req, res, b.workspaceId))) return;
    const text = String(b.text ?? '').trim() || 'Test from your Root automation. When it runs, its message lands here.';
    const out = await postAutomationSlack({ supabase: getSupabaseClient(), workspaceId: b.workspaceId, channelId: b.channel_id ?? null, userId: b.user_id ?? null, text });
    return res.status(out.ok ? 200 : 409).json(out);
  } catch (err) {
    console.error('[POST /api/slack/test]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
