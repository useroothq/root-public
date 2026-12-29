/**
 * Connect Linear (GET-825).
 *
 *   GET /api/workflow-providers/linear/oauth/authorize?workspace_id=   → { authUrl }   (owner/admin)
 *   GET /api/workflow-providers/linear/oauth/callback                  ← Linear's redirect (no session)
 *
 * Mounted BEFORE the generic authed /api/workflow-providers mount (index.mjs): the callback
 * carries no session, and the authed mount would answer it with auth_required first.
 *
 * Like Slack, the callback finishes the connection itself. The state is bound to the owner or
 * admin who started the flow and the workspace they started it in, and works once.
 */

import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { connectForbidden } from '../../providers/sourceScope.mjs';
import { auditLog } from '../../lib/audit.mjs';
import {
  linearConfigured, createLinearState, consumeLinearState, buildLinearAuthUrl, completeLinearConnection, connectLinearApiKey,
} from '../../providers/linear.mjs';
import { ensureLinearSyncWorkflow } from '../../lib/linearWorkflowTemplate.mjs';
import { appUrl } from '../../lib/linearSend.mjs';

export const oauthLinearRouter = Router();

const done = (params) => `${appUrl()}/oauth-callback.html?${new URLSearchParams(params)}`;

oauthLinearRouter.get('/authorize', verifySupabaseAuth, async (req, res) => {
  const workspaceId = req.query.workspace_id || req.query.workspaceId;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  if (req.workspaceId && req.workspaceId !== workspaceId) return res.status(403).json({ error: 'workspace_not_found_or_unauthorized' });
  // A company tool: owners and admins connect it (GET-232).
  const forbidden = await connectForbidden(getSupabaseClient(), { workspaceId, userId: req.internalUserId, providerName: 'linear' });
  if (forbidden) return res.status(403).json(forbidden);
  if (!linearConfigured()) return res.status(500).json({ error: 'linear_not_configured', message: 'Set LINEAR_CLIENT_ID and LINEAR_CLIENT_SECRET.' });
  const { state } = createLinearState({ workspaceId, userId: req.internalUserId, connectionName: String(req.query.connectionName || 'Linear') });
  return res.json({ authUrl: buildLinearAuthUrl({ state }) });
});

oauthLinearRouter.get('/callback', async (req, res) => {
  const { code, state, error: oauthError } = req.query;
  if (oauthError) return res.redirect(done({ oauth_error: String(oauthError) }));
  if (!code || !state) return res.redirect(done({ oauth_error: 'missing_code_or_state' }));
  const pending = consumeLinearState(state);
  if (!pending) return res.redirect(done({ oauth_error: 'invalid_state' }));
  try {
    const conn = await completeLinearConnection(getSupabaseClient(), {
      workspaceId: pending.workspaceId, userId: pending.userId, code: String(code), connectionName: pending.connectionName,
    });
    await ensureLinearSyncWorkflow(getSupabaseClient(), { workspaceId: pending.workspaceId, userId: pending.userId }).catch(() => null);
    auditLog({
      actor_user_id: pending.userId ?? null, action: 'integration.connect', target_type: 'connection',
      target_id: conn.id, target_workspace_id: pending.workspaceId, metadata: { provider: 'linear' },
    });
    return res.redirect(done({ oauth_success: 'true', connection_id: conn.id }));
  } catch (err) {
    console.error('[LINEAR_OAUTH_CALLBACK]', err?.message || err);
    return res.redirect(done({ oauth_error: 'callback_failed' }));
  }
});

// Connect Linear directly with a Linear API key (lin_api_..., GET-1946) — owner/admin only.
oauthLinearRouter.post('/api-key', verifySupabaseAuth, async (req, res) => {
  const workspaceId = req.body?.workspace_id || req.query.workspace_id || req.query.workspaceId || req.workspaceId;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  if (req.workspaceId && req.workspaceId !== workspaceId) return res.status(403).json({ error: 'workspace_not_found_or_unauthorized' });
  const forbidden = await connectForbidden(getSupabaseClient(), { workspaceId, userId: req.internalUserId, providerName: 'linear' });
  if (forbidden) return res.status(403).json(forbidden);
  try {
    const conn = await connectLinearApiKey(getSupabaseClient(), {
      workspaceId,
      userId: req.internalUserId,
      apiKey: req.body?.api_key,
      connectionName: String(req.body?.connectionName || 'Linear'),
    });
    const wfResult = await ensureLinearSyncWorkflow(getSupabaseClient(), { workspaceId, userId: req.internalUserId }).catch(() => null);
    auditLog({
      actor_user_id: req.internalUserId ?? null,
      action: 'integration.connect',
      target_type: 'connection',
      target_id: conn.id,
      target_workspace_id: workspaceId,
      metadata: { provider: 'linear', auth_type: 'api_key' },
    });
    return res.json({ connected: true, connection_id: conn.id, organization: conn.organization, teams: conn.teams, workflow_id: wfResult?.workflow?.id ?? null });
  } catch (err) {
    const status = err?.code === 'invalid_api_key' || err?.code === 'linear_graphql' ? 400
      : err?.code === 'linear_unauthorized' ? 401 : 500;
    const message = status === 500 ? 'Could not connect Linear.' : (err?.message || 'Could not connect Linear.');
    return res.status(status).json({ error: err?.code || 'linear_connect_failed', message });
  }
});
