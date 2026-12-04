// A teammate's own WhatsApp (GET-1354), on the generic /api/workflow-providers/whatsapp/oauth path
// the Connect button calls, so the Integrations page needs nothing of its own: Connect asks for an
// authUrl, opens it in a popup, and the popup lands on oauth-callback.html.
//
//   GET  /authorize  member, Team only → Unipile's hosted window (providers: WHATSAPP, a QR code)
//   POST /notify     Unipile, server to server: { status, account_id, name = our signed state }
//   GET  /callback   the popup, after the phone is linked: waits for the saved row, then closes
//
// Must be mounted before the authed generic /api/workflow-providers mount (hosted/index.mjs): the
// notify and callback requests carry no session.
import { Router } from 'express';
import express from 'express';
import { getSupabaseClient, inboundToken } from '@useroothq/core';
import { unipileApi, backfillWhatsApp } from '@useroothq/core/features';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { connectForbidden } from '../../providers/sourceScope.mjs';
import { publicApiBase } from '../../lib/publicApiBase.mjs';
import { auditLog } from '../../lib/audit.mjs';
import { connectState, readConnectState, saveWhatsAppConnection, STATE_TTL_MS } from '../../lib/whatsappConnect.mjs';

export const oauthWhatsAppRouter = Router();

const base = () => `${publicApiBase()}/api/workflow-providers/whatsapp/oauth`;
const appUrl = () => process.env.APP_URL || 'https://app.useroothq.com';

/** Where Unipile pushes this member's messages: the worker's inbound door, with its token. */
export function whatsappWebhookUrl(workspaceId) {
  return `${publicApiBase()}/inbound/whatsapp?workspace_id=${encodeURIComponent(workspaceId)}&token=${inboundToken('whatsapp', workspaceId)}`;
}

oauthWhatsAppRouter.get('/authorize', verifySupabaseAuth, async (req, res) => {
  const workspaceId = req.query.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  if (!req.internalUserId) return res.status(401).json({ error: 'auth_required' });
  const forbidden = await connectForbidden(getSupabaseClient(), { workspaceId, userId: req.internalUserId, providerName: 'whatsapp' });
  if (forbidden) return res.status(403).json(forbidden);
  if (!process.env.UNIPILE_API_KEY || !process.env.UNIPILE_DSN) {
    return res.status(503).json({ error: 'whatsapp_not_configured', message: "WhatsApp isn't set up on this server yet." });
  }
  try {
    const state = connectState(workspaceId, req.internalUserId);
    // Unipile wants a whole-second ISO time in the future.
    const expiresOn = new Date(Date.now() + 60 * 60 * 1000).toISOString().replace(/\.\d{3}Z$/, '.000Z');
    const link = await unipileApi().post('/hosted/accounts/link', {
      type: 'create',
      providers: ['WHATSAPP'],
      api_url: `https://${process.env.UNIPILE_DSN}`,
      expiresOn,
      name: state,
      notify_url: `${base()}/notify`,
      success_redirect_url: `${base()}/callback?state=${encodeURIComponent(state)}`,
      failure_redirect_url: `${appUrl()}/oauth-callback.html?oauth_error=whatsapp_not_linked`,
    });
    if (!link?.url) return res.status(502).json({ error: 'whatsapp_link_failed', message: "Couldn't open the WhatsApp window. Try again." });
    return res.json({ authUrl: link.url });
  } catch (err) {
    console.error('[WHATSAPP_CONNECT] authorize failed:', err.message);
    return res.status(502).json({ error: 'whatsapp_link_failed', message: "Couldn't open the WhatsApp window. Try again." });
  }
});

/**
 * Bind a linked account to the member who started the connect: save it, point Unipile's message
 * webhook at us for this account only, and read the last 30 days of their chats with customers.
 */
export async function completeWhatsAppConnect(db, { workspaceId, userId, accountId }, { api = unipileApi() } = {}) {
  const details = await api.get(`/accounts/${encodeURIComponent(accountId)}`).catch(() => null);
  const saved = await saveWhatsAppConnection(db, { workspaceId, userId, accountId, details });
  const { data: row } = await db.from('workflow_provider_connections').select('encrypted_credentials').eq('id', saved.connectionId).maybeSingle();
  const creds = row?.encrypted_credentials ?? {};
  if (!creds.webhook_id) {
    try {
      const hook = await api.post('/webhooks', {
        source: 'messaging',
        request_url: whatsappWebhookUrl(workspaceId),
        account_ids: [accountId],
        events: ['message_received'],
        name: `ownable-whatsapp-${saved.connectionId}`,
        format: 'json',
      });
      if (hook?.webhook_id) {
        await db.from('workflow_provider_connections')
          .update({ encrypted_credentials: { ...creds, webhook_id: hook.webhook_id } }).eq('id', saved.connectionId);
      }
    } catch (err) {
      // The history read still runs; a missing webhook shows as no new messages, and a reconnect retries it.
      console.warn('[WHATSAPP_CONNECT] webhook registration failed:', err.message);
    }
  }
  auditLog({
    actor_user_id: userId, action: 'integration.connect', target_type: 'connection', target_id: saved.connectionId,
    target_workspace_id: workspaceId,
    metadata: { provider: 'WhatsApp', provider_type: 'whatsapp', via: saved.reconnected ? 'unipile_reconnect' : 'unipile_connect' },
  });
  backfillWhatsApp(db, { workspaceId, ownerUserId: userId, accountId }, { api })
    .then((s) => console.log('[WHATSAPP_BACKFILL]', saved.connectionId, s))
    .catch((err) => console.warn('[WHATSAPP_BACKFILL] failed:', err.message));
  return saved;
}

const LINKED = new Set(['CREATION_SUCCESS', 'RECONNECTED']);

oauthWhatsAppRouter.post('/notify', express.json(), async (req, res) => {
  const { status, account_id: accountId, name } = req.body ?? {};
  const who = readConnectState(name);
  if (!who) return res.status(401).json({ error: 'invalid_state' });
  if (!LINKED.has(String(status)) || !accountId) return res.json({ ok: true, skipped: status ?? 'no_status' });
  try {
    await completeWhatsAppConnect(getSupabaseClient(), { ...who, accountId });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[WHATSAPP_CONNECT] notify failed:', err.message);
    // 200: a retry would hit the same refusal (an account someone else holds), and Unipile's
    // retries are not ours to rely on. The popup's callback reports that nothing was saved.
    return res.json({ ok: false, error: err.message });
  }
});

/** The member's connection made since this state was issued, if Unipile's notify has landed. */
async function connectedSince(db, { workspaceId, userId }, sinceMs) {
  const { data: provider } = await db.from('workflow_providers').select('id').eq('name', 'whatsapp').maybeSingle();
  if (!provider) return null;
  const { data } = await db.from('workflow_provider_connections').select('id, last_test_at')
    .eq('workspace_id', workspaceId).eq('provider_id', provider.id).eq('owner_user_id', userId)
    .gte('last_test_at', new Date(sinceMs).toISOString()).limit(1);
  return data?.[0] ?? null;
}

oauthWhatsAppRouter.get('/callback', async (req, res) => {
  const who = readConnectState(req.query.state);
  if (!who) return res.redirect(`${appUrl()}/oauth-callback.html?oauth_error=invalid_state`);
  const db = getSupabaseClient();
  // The state was issued STATE_TTL_MS before it expires; anything saved after that is this connect.
  const issuedAt = Number(String(req.query.state).split('.')[2]) - STATE_TTL_MS;
  try {
    // Unipile's notify and this redirect race. Give the notify a few seconds to land.
    for (let i = 0; i < 10; i++) {
      const row = await connectedSince(db, who, issuedAt);
      if (row) return res.redirect(`${appUrl()}/oauth-callback.html?oauth_success=true&connection_id=${row.id}`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  } catch (err) {
    console.error('[WHATSAPP_CONNECT] callback failed:', err.message);
  }
  return res.redirect(`${appUrl()}/oauth-callback.html?oauth_error=whatsapp_not_saved`);
});
