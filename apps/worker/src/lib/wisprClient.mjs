// Talking to Wispr Flow (GET-1136). Wispr has no REST API and no API keys: its one server surface
// is its MCP (streamable HTTP) behind OAuth, so this is a small MCP client over a connection's
// tokens. The sign-in itself is the API's (apps/api/src/providers/wispr.mjs).
//
// Refresh tokens are single-use, and the poller, the backfill and a re-ingest can all want a token
// at once. Two refreshes with the same token would look like a replay and kill the grant, so each
// connection refreshes one at a time, and always from the row as stored now.

import { encrypt, decrypt } from '../utils/encryption.mjs';

export const WISPR_MCP_URL = 'https://api.wisprflow.ai/connect/mcp';
const TOKEN_URL = 'https://mcp-auth.wisprflow.com/oauth2/token';
const PROTOCOL_VERSION = '2025-06-18';
const REFRESH_MARGIN_MS = 60_000;
const TRANSCRIPT_PAGE = 40_000;   // the server's maximum
const TRANSCRIPT_PAGES = 12;      // 480k characters; the graph keeps 100k

const nearExpiry = (creds) => {
  const at = Date.parse(creds?.expires_at ?? '');
  return !Number.isFinite(at) || at - Date.now() < REFRESH_MARGIN_MS;
};

/** The JSON-RPC reply with this id out of a response body, JSON or an event stream. */
export function parseMcpBody(text, contentType, id) {
  if (!String(contentType).includes('text/event-stream')) return JSON.parse(text);
  for (const line of String(text).split('\n')) {
    if (!line.startsWith('data:')) continue;
    try {
      const msg = JSON.parse(line.slice(5).trim());
      if (msg?.id === id) return msg;
    } catch { /* a keep-alive or a partial line */ }
  }
  return null;
}

/** A tools/call result as data. A tool-level error throws with the tool's own words. */
export function toolResult(result) {
  const text = (result?.content ?? []).filter(c => c?.type === 'text').map(c => c.text).join('');
  if (result?.isError) throw Object.assign(new Error(text || 'Wispr tool error'), { code: 'wispr_tool_error' });
  if (result?.structuredContent) return result.structuredContent;
  return JSON.parse(text);
}

// In flight per connection, across every client in this process.
const refreshing = new Map();

async function loadCreds(supabase, connectionId) {
  const { data } = await supabase.from('workflow_provider_connections')
    .select('encrypted_credentials').eq('id', connectionId).maybeSingle();
  return data?.encrypted_credentials ?? null;
}

async function refreshTokens(supabase, connectionId, rejected, fetchImpl) {
  const creds = await loadCreds(supabase, connectionId);
  if (!creds) throw Object.assign(new Error('Wispr connection is gone'), { code: 'wispr_reconnect' });
  // Someone else may already have refreshed: the stored token is then newer than the one refused.
  const stored = decrypt(creds.access_token);
  if (stored && stored !== rejected && !nearExpiry(creds)) return stored;

  const res = await fetchImpl(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      grant_type: 'refresh_token', refresh_token: decrypt(creds.refresh_token) ?? '',
      client_id: creds.client_id, resource: WISPR_MCP_URL,
    }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.access_token) {
    // 400/401 is the grant itself. A 5xx or 429 is Wispr's bad minute: the connection stays, and
    // the next tick tries again.
    if (res.status === 400 || res.status === 401) {
      await supabase.from('workflow_provider_connections').update({ is_verified: false }).eq('id', connectionId);
      throw Object.assign(new Error('Wispr Flow needs a reconnect'), { code: 'wispr_reconnect' });
    }
    throw new Error(`Wispr token refresh returned ${res.status}`);
  }
  const fresh = {
    ...creds,
    access_token: encrypt(body.access_token),
    refresh_token: body.refresh_token ? encrypt(body.refresh_token) : creds.refresh_token,
    expires_at: new Date(Date.now() + (Number(body.expires_in) || 300) * 1000).toISOString(),
  };
  // Re-read so a cursor saved while the refresh ran is not written back over.
  const latest = await loadCreds(supabase, connectionId);
  const { error } = await supabase.from('workflow_provider_connections')
    .update({ encrypted_credentials: { ...latest, ...fresh, wispr_cursor: latest?.wispr_cursor ?? creds.wispr_cursor } })
    .eq('id', connectionId);
  if (error) throw new Error(error.message);
  return body.access_token;
}

function refreshOnce(supabase, connectionId, rejected, fetchImpl) {
  const running = refreshing.get(connectionId);
  if (running) return running;
  const p = refreshTokens(supabase, connectionId, rejected, fetchImpl)
    .finally(() => refreshing.delete(connectionId));
  refreshing.set(connectionId, p);
  return p;
}

const RATE_LIMIT_WAITS_MS = [5_000, 15_000, 30_000];

/** A client for one connection: `call(tool, args)` returns the tool's data. */
export function wisprClient(supabase, conn, { fetchImpl = globalThis.fetch, sleep = (ms) => new Promise(r => setTimeout(r, ms)) } = {}) {
  let token = null;
  let sessionId = null;
  let initialized = false;
  let nextId = 1;

  const post = (message) => fetchImpl(WISPR_MCP_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json', Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`, 'MCP-Protocol-Version': PROTOCOL_VERSION,
      ...(sessionId ? { 'Mcp-Session-Id': sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: '2.0', ...message }),
  });

  // Wispr's limit passes in seconds. Giving up on the first 429 lost the same meetings every run.
  async function postPatiently(message) {
    for (const wait of RATE_LIMIT_WAITS_MS) {
      const res = await post(message);
      if (res.status !== 429) return res;
      await sleep((Number(res.headers.get('retry-after')) * 1000) || wait);
    }
    return post(message);
  }

  async function rpc(method, params) {
    const id = nextId++;
    const res = await postPatiently({ id, method, params });
    if (res.status === 401) throw Object.assign(new Error('Wispr refused the token'), { code: 'wispr_unauthorized' });
    if (res.status === 429) throw Object.assign(new Error('Wispr rate limit'), { rateLimited: true });
    if (!res.ok) throw new Error(`Wispr MCP returned ${res.status}`);
    sessionId = res.headers.get('mcp-session-id') || sessionId;
    const reply = parseMcpBody(await res.text(), res.headers.get('content-type') ?? '', id);
    if (reply?.error) throw new Error(`Wispr MCP: ${reply.error.message}`);
    return reply?.result;
  }

  async function open() {
    if (initialized) return;
    await rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'Root', version: '1.0.0' },
    });
    await post({ method: 'notifications/initialized' });
    initialized = true;
  }

  async function ensureToken() {
    if (token) return;
    const creds = conn.encrypted_credentials;
    const usable = creds?.access_token && !nearExpiry(creds) && !refreshing.has(conn.id);
    token = usable ? decrypt(creds.access_token) : await refreshOnce(supabase, conn.id, null, fetchImpl);
  }

  return {
    async call(tool, args = {}) {
      await ensureToken();
      const attempt = async () => {
        await open();
        return toolResult(await rpc('tools/call', { name: tool, arguments: args }));
      };
      try {
        return await attempt();
      } catch (err) {
        if (err?.code !== 'wispr_unauthorized') throw err;
        token = await refreshOnce(supabase, conn.id, token, fetchImpl);
        initialized = false; sessionId = null;
        return attempt();
      }
    },
  };
}

// The transcript comes wrapped in markers that tell a model its labels are data, with a note where
// a page was cut. Neither belongs in what we keep.
// Only what Wispr appends comes off: a page can end on a real newline between two speakers, and
// trimming it would run them together when the pages are joined.
const OPENING = /^<<<[^\n]*>>>\n/;
const CLOSING = /\n?<<<END TRANSCRIPT>>>\s*$/;
const TRUNCATED = /\n\n\(\.\.\.truncated[^\n]*start_char=(\d+)[^\n]*\)$/;

export function cleanTranscriptPage(raw) {
  const s = String(raw ?? '').replace(OPENING, '').replace(CLOSING, '');
  const next = s.match(TRUNCATED)?.[1];
  return { text: s.replace(TRUNCATED, ''), next: next ? Number(next) : null };
}

/** A meeting's whole transcript, page by page. Empty when it has none. */
export async function readTranscript(client, meetingId) {
  let out = '';
  let start = 0;
  for (let page = 0; page < TRANSCRIPT_PAGES; page++) {
    const d = await client.call('get_meeting', {
      meeting_id: meetingId, view_transcript: { start_char: start, char_limit: TRANSCRIPT_PAGE },
    });
    const { text, next } = cleanTranscriptPage(d?.transcript);
    out += text;
    if (next == null || next <= start) break;
    start = next;
  }
  return out;
}
