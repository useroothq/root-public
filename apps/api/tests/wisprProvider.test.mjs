// Wispr Flow connection (GET-1136): a client registered per sign-in, PKCE, tokens encrypted at
// rest, one personal connection per member, and a reconnect that keeps the scan's place.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fakeDb } from '../../worker/tests/fakeDb.mjs';

process.env.ENCRYPTION_KEY = 'c'.repeat(64);
const ENV = { WISPR_REDIRECT_URI: 'https://api.example.com/api/workflow-providers/wispr/oauth/callback' };
const W = await import('../src/providers/wispr.mjs');
const { decrypt } = await import('../src/providers/crypto.mjs');

const seed = () => ({ workflow_providers: [{ id: 'p-wispr', name: 'wispr' }], workflow_provider_connections: [] });
const jwt = (claims) => `h.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.s`;

function fakeAuth({ registerStatus = 201, tokenStatus = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/oauth2/register')) {
      return new Response(JSON.stringify({ client_id: 'client_new' }), { status: registerStatus });
    }
    return new Response(JSON.stringify({
      access_token: 'acc', refresh_token: 'ref', expires_in: 300, id_token: jwt({ email: 'ada@personal.example' }),
    }), { status: tokenStatus });
  };
  return { calls, fetchImpl };
}

test('starting a sign-in registers a public client and sends PKCE and offline access', async () => {
  const { calls, fetchImpl } = fakeAuth();
  const { authUrl, state } = await W.startWisprSignIn({ workspaceId: 'ws', userId: 'u1', env: ENV, fetchImpl });
  const reg = JSON.parse(calls[0].init.body);
  assert.deepEqual(reg.redirect_uris, [ENV.WISPR_REDIRECT_URI]);
  assert.equal(reg.token_endpoint_auth_method, 'none');
  const url = new URL(authUrl);
  assert.equal(url.origin + url.pathname, 'https://mcp-auth.wisprflow.com/oauth2/authorize');
  assert.equal(url.searchParams.get('client_id'), 'client_new');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('resource'), 'https://api.wisprflow.ai/connect/mcp');
  assert.ok(url.searchParams.get('scope').split(' ').includes('offline_access'));
  const pending = W.consumeWisprState(state);
  assert.equal(crypto.createHash('sha256').update(pending.verifier).digest('base64url'), url.searchParams.get('code_challenge'));
});

test('state works once, and only with what started it', async () => {
  const { fetchImpl } = fakeAuth();
  const { state } = await W.startWisprSignIn({ workspaceId: 'ws', userId: 'u1', env: ENV, fetchImpl });
  assert.equal(W.consumeWisprState('forged'), null);
  assert.equal(W.consumeWisprState(state).userId, 'u1');
  assert.equal(W.consumeWisprState(state), null);
});

test('a refused registration says so', async () => {
  const { fetchImpl } = fakeAuth({ registerStatus: 400 });
  await assert.rejects(W.startWisprSignIn({ workspaceId: 'ws', userId: 'u1', env: ENV, fetchImpl }), /register/i);
});

const pending = { workspaceId: 'ws', userId: 'u1', clientId: 'client_new', verifier: 'v'.repeat(43), connectionName: 'Wispr Flow' };

test('finishing a sign-in saves one personal connection, encrypted, under the member', async () => {
  const db = fakeDb(seed());
  const { calls, fetchImpl } = fakeAuth();
  const conn = await W.completeWisprConnection(db, { pending, code: 'abc', env: ENV, fetchImpl });
  const form = Object.fromEntries(new URLSearchParams(calls[0].init.body));
  assert.equal(form.code_verifier, pending.verifier);
  assert.equal(form.client_id, 'client_new');
  assert.equal(form.redirect_uri, ENV.WISPR_REDIRECT_URI);
  const row = db.tables.workflow_provider_connections.find(r => r.id === conn.id);
  assert.equal(row.owner_user_id, 'u1');
  assert.equal(row.account_email, 'ada@personal.example');
  assert.equal(row.is_verified, true);
  assert.equal(decrypt(row.encrypted_credentials.access_token), 'acc');
  assert.equal(decrypt(row.encrypted_credentials.refresh_token), 'ref');
  assert.notEqual(row.encrypted_credentials.access_token, 'acc');
  assert.equal(row.encrypted_credentials.client_id, 'client_new');
});

test('a reconnect replaces the tokens and keeps the place the scan had reached', async () => {
  const db = fakeDb(seed());
  db.tables.workflow_provider_connections.push({
    id: 'c1', workspace_id: 'ws', provider_id: 'p-wispr', name: 'Wispr Flow', owner_user_id: 'u1', is_verified: false,
    encrypted_credentials: { access_token: 'dead', wispr_cursor: '2026-11-01T00:00:00.000Z' },
  });
  const { fetchImpl } = fakeAuth();
  const conn = await W.completeWisprConnection(db, { pending, code: 'abc', env: ENV, fetchImpl });
  assert.equal(conn.id, 'c1');
  assert.equal(db.tables.workflow_provider_connections.length, 1);
  const row = db.tables.workflow_provider_connections[0];
  assert.equal(row.is_verified, true);
  assert.equal(row.encrypted_credentials.wispr_cursor, '2026-11-01T00:00:00.000Z');
  assert.equal(decrypt(row.encrypted_credentials.access_token), 'acc');
});

test('a teammate gets their own connection, not the first person\'s', async () => {
  const db = fakeDb(seed());
  db.tables.workflow_provider_connections.push({
    id: 'c1', workspace_id: 'ws', provider_id: 'p-wispr', name: 'Wispr Flow', owner_user_id: 'u1', is_verified: true, encrypted_credentials: {},
  });
  const { fetchImpl } = fakeAuth();
  const conn = await W.completeWisprConnection(db, { pending: { ...pending, userId: 'u2' }, code: 'abc', env: ENV, fetchImpl });
  assert.notEqual(conn.id, 'c1');
  const row = db.tables.workflow_provider_connections.find(r => r.id === conn.id);
  assert.equal(row.owner_user_id, 'u2');
  assert.equal(row.name, 'Wispr Flow 2');
});

test('a failed code exchange saves nothing', async () => {
  const db = fakeDb(seed());
  const { fetchImpl } = fakeAuth({ tokenStatus: 400 });
  await assert.rejects(W.completeWisprConnection(db, { pending, code: 'abc', env: ENV, fetchImpl }));
  assert.equal(db.tables.workflow_provider_connections.length, 0);
});

test('Wispr Flow is in the catalogue as a personal meeting source signed into with OAuth', async () => {
  const { getProvider, scopeOf } = await import('../src/providers/catalogue.mjs');
  const p = getProvider('wispr');
  assert.equal(p.auth, 'oauth2');
  assert.equal(p.category, 'meetings');
  assert.equal(p.webhook, 'none');
  assert.equal(scopeOf('wispr'), 'personal');
});
