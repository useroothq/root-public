import { Router } from 'express';
import crypto from 'crypto';
import { getSupabaseClient, recogniseOwnPeople } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { connectForbidden } from '../../providers/sourceScope.mjs';
import { encrypt } from '../../utils/crypto.mjs';
import { auditLog } from '../../lib/audit.mjs';

export const oauthSlackRouter = Router();
// A teammate's own Slack (GET-985), on the generic /api/workflow-providers/slack_personal/oauth
// path the Connect button calls. Same callback URL as the workspace install, so nothing changes
// in the Slack app's settings; the state says which of the two a sign-in is.
export const oauthSlackPersonalRouter = Router();

// Personal connection: one person's own DMs and group DMs (GET-1012), read-only. No bot, no
// channels, no workspace change. mpim:* must also be in the live app's User Token Scopes, or Slack
// refuses the sign-in; a member who connected before reads 1:1 DMs until they reconnect.
export const PERSONAL_USER_SCOPES = ['im:history', 'im:read', 'mpim:history', 'mpim:read', 'users:read', 'users:read.email'].join(',');

// Bot token scopes — the bot user that lives in channels and answers @mentions.
// This is what turns the connection from "read my DMs" into the in-channel bot.
const BOT_SCOPES = [
  'app_mentions:read',           // hear @Root
  'chat:write',                  // post answers
  'reactions:write',             // the "working…" eyes reaction
  'commands',                    // the /root slash command
  'channels:read', 'groups:read',// resolve channel name -> account hint
  'channels:history', 'groups:history', // explicitly shared public/private ingestion
  'im:history', 'im:write',      // match the bot DM subscriptions in the manifest
  'users:read',    'users:read.email', // map a Slack user to a Root contact
].join(',');

// In-memory CSRF state (10-min TTL)
export const oauthStates = new Map();
setInterval(() => {
  const cutoff = Date.now() - 600_000;
  for (const [k, v] of oauthStates) if (v.timestamp < cutoff) oauthStates.delete(k);
}, 60_000).unref?.();   // unref: a sweep timer must never keep the process (or test runner) alive

// GET /api/oauth/slack/authorize  — authenticated, returns authUrl
oauthSlackRouter.get('/authorize', verifySupabaseAuth, async (req, res) => {
  // The frontend's generic OAuth path sends workspace_id (snake_case); some
  // older callers use workspaceId (camelCase). Accept either.
  const workspaceId = req.query.workspaceId || req.query.workspace_id;
  const { connectionName } = req.query;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  // A company source: owners and admins connect it (GET-232).
  const forbidden = await connectForbidden(getSupabaseClient(), { workspaceId: workspaceId, userId: req.internalUserId, providerName: 'slack' });
  if (forbidden) return res.status(403).json(forbidden);
  if (!process.env.SLACK_CLIENT_ID) return res.status(500).json({ error: 'slack_not_configured' });

  const state = crypto.randomBytes(32).toString('hex');
  oauthStates.set(state, {
    workspaceId,
    connectionName: connectionName || 'Slack',
    userId: req.internalUserId,
    timestamp: Date.now(),
  });

  const url = new URL('https://slack.com/oauth/v2/authorize');
  url.searchParams.set('client_id', process.env.SLACK_CLIENT_ID);
  // Bot scopes only (GET-985). The install used to collect the installer's own user token as well,
  // and a DM reader then filed that one person's DMs for everyone. Reading anyone's DMs now takes
  // their own personal connection.
  url.searchParams.set('scope', BOT_SCOPES);
  url.searchParams.set('redirect_uri', redirectUri());
  url.searchParams.set('state', state);

  return res.json({ authUrl: url.toString() });
});

const redirectUri = () => process.env.SLACK_REDIRECT_URI || `${process.env.API_URL || 'https://api.useroothq.com'}/api/oauth/slack/callback`;

// GET /api/workflow-providers/slack_personal/oauth/authorize — any member, for themselves.
oauthSlackPersonalRouter.get('/authorize', verifySupabaseAuth, async (req, res) => {
  const workspaceId = req.query.workspaceId || req.query.workspace_id;
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id_required' });
  // Personal by scope, so this passes for every member; kept so the rule lives in one place.
  const forbidden = await connectForbidden(getSupabaseClient(), { workspaceId, userId: req.internalUserId, providerName: 'slack_personal' });
  if (forbidden) return res.status(403).json(forbidden);
  if (!process.env.SLACK_CLIENT_ID) return res.status(500).json({ error: 'slack_not_configured' });
  const state = crypto.randomBytes(32).toString('hex');
  oauthStates.set(state, { kind: 'personal', workspaceId, userId: req.internalUserId, timestamp: Date.now() });
  const url = new URL('https://slack.com/oauth/v2/authorize');
  url.searchParams.set('client_id', process.env.SLACK_CLIENT_ID);
  url.searchParams.set('user_scope', PERSONAL_USER_SCOPES);
  url.searchParams.set('redirect_uri', redirectUri());
  url.searchParams.set('state', state);
  return res.json({ authUrl: url.toString() });
});

/**
 * Save a teammate's own Slack (GET-985): one row per member and Slack team, owned by them, under
 * the personal provider, so the workspace install and every reader of it are untouched. A
 * reconnect updates the member's row and keeps when they first connected, which is where the
 * 30-day history read starts from.
 */
export async function savePersonalSlackConnection(supabase, { workspaceId, userId, token, now = new Date() }) {
  const userToken = token.authed_user?.access_token;
  const slackUserId = token.authed_user?.id;
  const teamId = token.team?.id;
  if (!userToken || !slackUserId || !teamId) throw new Error('slack_personal_token_missing');
  const { data: provider } = await supabase.from('workflow_providers').select('id').eq('name', 'slack_personal').maybeSingle();
  if (!provider) throw new Error('slack_personal_provider_missing');
  const { data: mine } = await supabase.from('workflow_provider_connections')
    .select('id, name, encrypted_credentials').eq('workspace_id', workspaceId).eq('provider_id', provider.id).eq('owner_user_id', userId);
  const existing = (mine ?? []).find(r => r.encrypted_credentials?.slack_team_id === teamId) ?? null;
  const userEmail = token.user_email ?? null;
  const credentials = {
    user_token: encrypt(userToken),
    slack_user_id: slackUserId,
    slack_team_id: teamId,
    slack_team_name: token.team?.name ?? null,
    user_email: userEmail,
    scope: token.authed_user?.scope || '',
    connected_at: existing?.encrypted_credentials?.connected_at ?? now.toISOString(),
  };
  const fields = { encrypted_credentials: credentials, is_verified: true, last_test_at: now.toISOString(), account_email: userEmail };
  if (existing) {
    const { error } = await supabase.from('workflow_provider_connections').update(fields).eq('id', existing.id).eq('owner_user_id', userId);
    if (error) throw error;
    return { connectionId: existing.id, reconnected: true, teamId, teamName: credentials.slack_team_name };
  }
  // The card's line, like a mailbox's: whose Slack and which one. Unique per workspace and provider;
  // a member's two Slack workspaces with the same name get the team id too.
  const base = `${userEmail ?? slackUserId} · ${credentials.slack_team_name ?? teamId}`;
  const name = (mine ?? []).some(r => r.name === base) ? `${base} · ${teamId}` : base;
  const { data: created, error } = await supabase.from('workflow_provider_connections').insert({
    workspace_id: workspaceId, provider_id: provider.id, owner_user_id: userId, created_by: userId,
    name,
    ...fields,
  }).select('id').single();
  if (error) throw error;
  return { connectionId: created.id, reconnected: false, teamId, teamName: credentials.slack_team_name };
}

// GET /api/oauth/slack/callback  — no auth, redirect from Slack
oauthSlackRouter.get('/callback', async (req, res) => {
  const frontendUrl = process.env.APP_URL || 'https://app.useroothq.com';
  const { code, state, error: oauthError } = req.query;

  if (oauthError) return res.redirect(`${frontendUrl}/oauth-callback.html?oauth_error=${oauthError}`);
  if (!code || !state) return res.redirect(`${frontendUrl}/oauth-callback.html?oauth_error=missing_code_or_state`);

  const stateData = oauthStates.get(state);
  if (!stateData) return res.redirect(`${frontendUrl}/oauth-callback.html?oauth_error=invalid_state`);
  oauthStates.delete(state);

  try {
    const tokenRes = await fetch('https://slack.com/api/oauth.v2.access', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id:     process.env.SLACK_CLIENT_ID,
        client_secret: process.env.SLACK_CLIENT_SECRET,
        code,
        redirect_uri: redirectUri(),
      }),
    });
    const tokenData = await tokenRes.json();
    if (!tokenData.ok) throw new Error(tokenData.error || 'token_exchange_failed');

    if (stateData.kind === 'personal') {
      const email = await slackEmail(tokenData.authed_user?.id, tokenData.authed_user?.access_token);
      const saved = await savePersonalSlackConnection(getSupabaseClient(), {
        workspaceId: stateData.workspaceId, userId: stateData.userId, token: { ...tokenData, user_email: email } });
      auditLog({
        actor_user_id: stateData.userId ?? null, action: 'integration.connect', target_type: 'connection', target_id: saved.connectionId,
        target_workspace_id: stateData.workspaceId,
        metadata: { provider: 'Slack messages', provider_type: 'slack_personal', via: saved.reconnected ? 'oauth_reconnect' : 'oauth_connect', slack_team_id: saved.teamId ?? null },
      });
      console.log('[SLACK_OAUTH] Personal connection:', saved.connectionId, 'team:', saved.teamName, saved.reconnected ? '(reconnected)' : '');
      // Its address may be what tells us which domain is ours, before Slack places anyone (GET-1087).
      await recogniseOwnPeople(supabase, stateData.workspaceId).catch(() => {});
      return res.redirect(`${frontendUrl}/oauth-callback.html?oauth_success=true&connection_id=${saved.connectionId}`);
    }

    const botToken  = tokenData.access_token;      // the bot user's token
    const botUserId = tokenData.bot_user_id;
    const slackUserId = tokenData.authed_user?.id;
    const teamId   = tokenData.team?.id;
    const teamName = tokenData.team?.name;
    // The bot token is what makes the in-channel bot work. Require it.
    if (!botToken) throw new Error('No bot access token in Slack response');
    const userEmail = await slackEmail(slackUserId, botToken);

    const supabase = getSupabaseClient();
    const { data: provider } = await supabase.from('workflow_providers')
      .select('id').eq('name', 'slack').maybeSingle();
    if (!provider) throw new Error('Slack provider not found in database');

    const credentials = {
      // Bot token — powers the in-channel bot (@mentions, posting, slash command).
      // Stored encrypted; bot_user_id + slack_team_id stay plaintext so the Events
      // endpoint can look this connection up by team_id.
      bot_token:       encrypt(botToken),
      bot_user_id:     botUserId,
      bot_scope:       tokenData.scope || '',
      // No user token (GET-985): the installer's own DMs come in only through their personal connection.
      user_token:      null,
      slack_user_id:   slackUserId,
      slack_team_id:   teamId,
      slack_team_name: teamName,
      user_email:      userEmail,
      scope:           tokenData.authed_user?.scope || '',
    };

    // Upsert — one workspace install. The row already installed on this Slack team, else the newest
    // one (a second connect under another name made maybeSingle error and the callback insert a third).
    // Personal connections live under their own provider (GET-985), so they are never this row.
    const { data: rows } = await supabase.from('workflow_provider_connections')
      .select('id, encrypted_credentials').eq('workspace_id', stateData.workspaceId).eq('provider_id', provider.id)
      .order('created_at', { ascending: false });
    const existing = (rows ?? []).find(r => r.encrypted_credentials?.slack_team_id === teamId) ?? rows?.[0] ?? null;

    let connectionId;
    if (existing) {
      await supabase.from('workflow_provider_connections').update({
        encrypted_credentials: credentials,
        name: stateData.connectionName,
        is_verified: true,
        last_test_at: new Date().toISOString(),
      }).eq('id', existing.id);
      connectionId = existing.id;
    } else {
      const { data: created, error: insertErr } = await supabase.from('workflow_provider_connections').insert({
        workspace_id:          stateData.workspaceId,
        provider_id:           provider.id,
        name:                  stateData.connectionName,
        encrypted_credentials: credentials,
        created_by:            stateData.userId,
        is_verified:           true,
        last_test_at:          new Date().toISOString(),
      }).select('id').single();
      if (insertErr) throw insertErr;
      connectionId = created.id;
    }

    // Who connected or replaced the workspace's Slack, and what it replaced (GET-901): ids only.
    const before = existing?.encrypted_credentials ?? null;
    auditLog({
      actor_user_id: stateData.userId ?? null, action: 'integration.connect', target_type: 'connection', target_id: connectionId,
      target_workspace_id: stateData.workspaceId,
      metadata: { provider: stateData.connectionName || 'Slack', provider_type: 'slack', via: existing ? 'oauth_reconnect' : 'oauth_connect',
        slack_team_id: teamId ?? null, bot_user_id: botUserId ?? null,
        ...(existing ? { replaced: true, previous_team_id: before?.slack_team_id ?? null, previous_bot_user_id: before?.bot_user_id ?? null } : {}) },
    });
    console.log('[SLACK_OAUTH] Connected:', userEmail || slackUserId, 'team:', teamName, existing ? '(replaced the existing connection)' : '');
    return res.redirect(`${frontendUrl}/oauth-callback.html?oauth_success=true&connection_id=${connectionId}`);
  } catch (err) {
    console.error('[SLACK_OAUTH_CALLBACK_ERROR]', err.message);
    return res.redirect(`${frontendUrl}/oauth-callback.html?oauth_error=callback_failed&error_message=${encodeURIComponent(err.message)}`);
  }
});

/** The Slack member's email, read with whatever token the sign-in returned. Null when Slack hides it. */
async function slackEmail(slackUserId, token) {
  if (!slackUserId || !token) return null;
  try {
    const r = await fetch(`https://slack.com/api/users.info?user=${slackUserId}`, { headers: { Authorization: `Bearer ${token}` } });
    const info = await r.json();
    return info.user?.profile?.email || null;
  } catch {
    return null;
  }
}
