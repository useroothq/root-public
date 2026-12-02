/**
 * Wispr Flow (GET-1136): signing a member in.
 *
 * Wispr has no API keys and no developer console: its server surface is its MCP, behind standard
 * OAuth with dynamic client registration. So there is no client id to configure, on Cloud or on a
 * self-hosted install. Each sign-in registers a public client for this install's redirect URI, and
 * the connection keeps that client id, because its refresh token only works with it. PKCE stands
 * in for the secret we do not have.
 *
 * A personal source: one connection per member, for the meetings they recorded. Reading and token
 * refresh are the worker's (apps/worker/src/lib/wisprClient.mjs). Wispr has no revocation endpoint,
 * so a disconnect deletes the tokens on our side; the grant ends when the member removes it in Wispr.
 */

import crypto from 'crypto';
import { encryptValue as encrypt } from './crypto.mjs';
import { issuerUrl } from '../lib/oauth.mjs';

const AUTH = 'https://mcp-auth.wisprflow.com/oauth2';
export const WISPR_MCP_URL = 'https://api.wisprflow.ai/connect/mcp';
const SCOPES = 'openid email offline_access';
const STATE_TTL_MS = 600_000;

const trim = (v) => String(v ?? '').trim();

export function wisprRedirectUri(env = process.env) {
  return trim(env.WISPR_REDIRECT_URI) || `${issuerUrl()}/api/workflow-providers/wispr/oauth/callback`;
}

// In memory, ten minutes, one use: bound to the member and workspace that started it.
const states = new Map();
setInterval(() => {
  const cutoff = Date.now() - STATE_TTL_MS;
  for (const [k, v] of states) if (v.timestamp < cutoff) states.delete(k);
}, 60_000).unref?.();

export function consumeWisprState(state) {
  const v = states.get(String(state ?? ''));
  if (!v) return null;
  states.delete(String(state));
  return Date.now() - v.timestamp > STATE_TTL_MS ? null : v;
}

/** Registers a client and returns where to send the member. { authUrl, state } */
export async function startWisprSignIn({
  workspaceId, userId, connectionName = 'Wispr Flow', env = process.env, fetchImpl = globalThis.fetch,
}) {
  const redirectUri = wisprRedirectUri(env);
  const res = await fetchImpl(`${AUTH}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Root', redirect_uris: [redirectUri], grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'], token_endpoint_auth_method: 'none', scope: SCOPES,
    }),
  });
  const client = await res.json().catch(() => ({}));
  if (!res.ok || !client.client_id) {
    throw Object.assign(new Error(`Wispr refused to register a client (${res.status})`), { code: 'wispr_register_failed' });
  }

  const verifier = crypto.randomBytes(48).toString('base64url');
  const state = crypto.randomBytes(32).toString('hex');
  states.set(state, { workspaceId, userId, connectionName, clientId: client.client_id, verifier, timestamp: Date.now() });

  const url = new URL(`${AUTH}/authorize`);
  url.search = new URLSearchParams({
    client_id: client.client_id, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES, state,
    code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', resource: WISPR_MCP_URL,
  });
  return { authUrl: url.toString(), state };
}

// The address Wispr knows them by, off the sign-in's id token. A label on the connection, nothing
// more, so it is read without verifying and a token we cannot read just leaves it blank.
function emailOf(idToken) {
  try { return JSON.parse(Buffer.from(String(idToken).split('.')[1], 'base64url').toString()).email || null; }
  catch { return null; }
}

/** Exchanges the code and saves the member's connection, new or reconnected. */
export async function completeWisprConnection(supabase, { pending, code, env = process.env, fetchImpl = globalThis.fetch }) {
  const { workspaceId, userId, clientId, verifier, connectionName } = pending;
  const res = await fetchImpl(`${AUTH}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code, client_id: clientId, code_verifier: verifier,
      redirect_uri: wisprRedirectUri(env), resource: WISPR_MCP_URL,
    }),
  });
  const tokens = await res.json().catch(() => ({}));
  if (!res.ok || !tokens.access_token) {
    throw Object.assign(new Error(`Wispr token exchange failed (${res.status})`), { code: 'wispr_token_failed' });
  }
  if (!tokens.refresh_token) {
    // Without one the connection would die with the first access token and look fine until then.
    throw Object.assign(new Error('Wispr returned no refresh token'), { code: 'wispr_token_failed' });
  }

  const { data: provider } = await supabase.from('workflow_providers').select('id').eq('name', 'wispr').maybeSingle();
  if (!provider) throw Object.assign(new Error('wispr provider is not seeded'), { code: 'provider_not_configured' });
  const { data: rows } = await supabase.from('workflow_provider_connections')
    .select('id, name, owner_user_id, encrypted_credentials')
    .eq('workspace_id', workspaceId).eq('provider_id', provider.id);
  const mine = (rows ?? []).find(r => r.owner_user_id === userId);

  const credentials = {
    access_token: encrypt(tokens.access_token),
    refresh_token: encrypt(tokens.refresh_token),
    expires_at: new Date(Date.now() + (Number(tokens.expires_in) || 300) * 1000).toISOString(),
    client_id: clientId,
    // A reconnect carries on from where the scan was, rather than from now.
    ...(mine?.encrypted_credentials?.wispr_cursor ? { wispr_cursor: mine.encrypted_credentials.wispr_cursor } : {}),
  };
  const account_email = emailOf(tokens.id_token);
  const now = new Date().toISOString();

  if (mine) {
    const { error } = await supabase.from('workflow_provider_connections')
      .update({ encrypted_credentials: credentials, is_verified: true, last_test_at: now, ...(account_email ? { account_email } : {}) })
      .eq('id', mine.id);
    if (error) throw new Error(error.message);
    return { id: mine.id, workspace_id: workspaceId };
  }

  // The name is unique in a workspace, and each member holds their own connection.
  const taken = new Set((rows ?? []).map(r => r.name));
  let name = connectionName || 'Wispr Flow';
  for (let n = 2; taken.has(name); n++) name = `${connectionName || 'Wispr Flow'} ${n}`;

  const { data, error } = await supabase.from('workflow_provider_connections').insert({
    workspace_id: workspaceId, provider_id: provider.id, name, encrypted_credentials: credentials,
    created_by: userId, owner_user_id: userId, account_email, is_verified: true, last_test_at: now,
    mcp_endpoint: WISPR_MCP_URL,
  }).select('id').single();
  if (error) throw new Error(error.message);
  return { id: data.id, workspace_id: workspaceId };
}
