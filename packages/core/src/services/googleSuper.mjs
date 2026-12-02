// One Google consent for Gmail and Calendar (GET-1321). Composio keeps Gmail and Google Calendar as
// two toolkits, each its own consent screen. Its Google Super toolkit is one connection over both,
// with the same actions under its own prefix (GMAIL_FETCH_EMAILS → GOOGLESUPER_FETCH_EMAILS, checked
// against Composio's tool list on 2026-11-13). A Google Super account is saved as our usual two rows,
// Gmail and Calendar, sharing one Composio account and marked `composio_toolkit = 'GOOGLESUPER'`.
// Every caller keeps naming the Gmail and Calendar actions; the client renames them for those accounts.

export const GOOGLE_SUPER = 'GOOGLESUPER';

/** The Google Super name of a Gmail or Calendar action. Pure. */
export function superSlug(slug) {
  return String(slug).replace(/^(GMAIL|GOOGLECALENDAR)_/, `${GOOGLE_SUPER}_`);
}

const TTL_MS = 10 * 60_000;
const cache = new Map();   // Composio account id → { at, toolkit }

/** Which toolkit a Composio account was connected with: 'GOOGLESUPER', or null for the per-product ones. */
export async function composioToolkitOf(supabase, accountId, { now = Date.now } = {}) {
  if (!accountId || !supabase) return null;
  const hit = cache.get(accountId);
  if (hit && now() - hit.at < TTL_MS) return hit.toolkit;
  const { data, error } = await supabase.from('workflow_provider_connections').select('composio_toolkit')
    .eq('composio_connection_id', accountId).not('composio_toolkit', 'is', null).limit(1);
  // A database without the column yet (before its migration) has no Google Super accounts.
  const toolkit = error ? null : (data?.[0]?.composio_toolkit ?? null);
  cache.set(accountId, { at: now(), toolkit });
  if (cache.size > 5000) cache.clear();
  return toolkit;
}

/** Remember an account's toolkit at once (the connect that just saved it). */
export function rememberComposioToolkit(accountId, toolkit, { now = Date.now } = {}) {
  if (accountId) cache.set(accountId, { at: now(), toolkit: toolkit ?? null });
}

/**
 * The Composio client, renaming Gmail and Calendar actions for Google Super accounts. `toolkitOf`
 * (accountId) → toolkit. Wraps once; a client without tools passes through.
 */
export function withGoogleSuper(client, { toolkitOf }) {
  if (!client?.tools?.execute || client.__googleSuper) return client;
  const execute = client.tools.execute.bind(client.tools);
  client.tools.execute = async (slug, params = {}) => {
    const id = params?.connectedAccountId;
    if (id && /^(GMAIL|GOOGLECALENDAR)_/.test(String(slug))) {
      const toolkit = await Promise.resolve(toolkitOf(id)).catch(() => null);
      if (toolkit === GOOGLE_SUPER) return execute(superSlug(slug), params);
    }
    return execute(slug, params);
  };
  client.__googleSuper = true;
  return client;
}

/** Tests only. */
export function _forgetComposioToolkits() { cache.clear(); }
