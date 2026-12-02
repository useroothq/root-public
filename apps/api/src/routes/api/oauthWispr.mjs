/**
 * Connect Wispr Flow (GET-1136).
 *
 *   GET /api/workflow-providers/wispr/oauth/authorize?workspace_id=   → { authUrl }
 *   GET /api/workflow-providers/wispr/oauth/callback                  ← Wispr's redirect (no session)
 *
 * Mounted BEFORE the generic authed /api/workflow-providers mount (index.mjs): the callback carries
 * no session. It finishes the connection itself, against the state bound to the member who started.
 */

import { Router } from 'express';
import { getSupabaseClient, recogniseOwnPeople } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { connectForbidden } from '../../providers/sourceScope.mjs';
import { startWisprSignIn, consumeWisprState, completeWisprConnection } from '../../providers/wispr.mjs';
import { auditLog } from '../../lib/audit.mjs';
import { ingestOnConnect } from '../../lib/connectIngest.mjs';
import { captureProductEvent } from '../../lib/productEvents.mjs';
import { appUrl } from '../../lib/oauth.mjs';

export const oauthWisprRouter = Router();

const done = (params) => `${appUrl()}/oauth-callback.html?${new URLSearchParams(params)}`;

oauthWisprRouter.get('/authorize', verifySupabaseAuth, async (req, res) => {
  const workspaceId = req.query.workspace_id || req.query.workspaceId;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  if (req.workspaceId && req.workspaceId !== workspaceId) return res.status(403).json({ error: 'workspace_not_found_or_unauthorized' });
  const forbidden = await connectForbidden(getSupabaseClient(), { workspaceId, userId: req.internalUserId, providerName: 'wispr' });
  if (forbidden) return res.status(403).json(forbidden);
  try {
    const { authUrl } = await startWisprSignIn({
      workspaceId, userId: req.internalUserId, connectionName: String(req.query.connectionName || 'Wispr Flow'),
    });
    return res.json({ authUrl });
  } catch (err) {
    console.error('[WISPR_OAUTH_AUTHORIZE]', err?.message || err);
    return res.status(502).json({ error: 'wispr_unavailable', message: 'Wispr Flow could not start the sign-in. Try again.' });
  }
});

oauthWisprRouter.get('/callback', async (req, res) => {
  const { code, state, error: oauthError } = req.query;
  if (oauthError) return res.redirect(done({ oauth_error: String(oauthError) }));
  if (!code || !state) return res.redirect(done({ oauth_error: 'missing_code_or_state' }));
  const pending = consumeWisprState(state);
  if (!pending) return res.redirect(done({ oauth_error: 'invalid_state' }));
  const supabase = getSupabaseClient();
  try {
    const conn = await completeWisprConnection(supabase, { pending, code: String(code) });
    const { workspaceId, userId } = pending;
    captureProductEvent({ distinctId: userId, event: 'integration_connected', properties: { provider: 'wispr', category: 'meetings' }, workspaceId });
    auditLog({
      actor_user_id: userId ?? null, action: 'integration.connect', target_type: 'connection',
      target_id: conn.id, target_workspace_id: workspaceId, metadata: { provider: 'wispr' },
    });
    // Same order as every other source (connect.mjs): know our own people before reading meetings.
    await recogniseOwnPeople(supabase, workspaceId).catch(() => {});
    ingestOnConnect(workspaceId, 'wispr', { supabase, userId })
      .catch(e => console.error('[WISPR_OAUTH] ingest failed:', e?.message || e));
    return res.redirect(done({ oauth_success: 'true', connection_id: conn.id }));
  } catch (err) {
    console.error('[WISPR_OAUTH_CALLBACK]', err?.message || err);
    return res.redirect(done({ oauth_error: 'callback_failed' }));
  }
});
