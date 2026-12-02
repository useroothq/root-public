// Where a connection opened in a new tab sends the browser when it is done (GET-1350).

/**
 * The page Composio sends the browser to after consent (GET-1350): only our own /connected.html, on
 * the origin the request came from. Anything else is dropped, so this is never an open redirect. Pure.
 */
export function safeCallbackUrl(raw, origin) {
  if (!raw || !origin) return null;
  try {
    const u = new URL(String(raw));
    const o = new URL(String(origin));
    if (u.origin !== o.origin || u.pathname !== '/connected.html') return null;
    if (u.protocol !== 'https:' && u.hostname !== 'localhost' && u.hostname !== '127.0.0.1') return null;
    return `${u.origin}/connected.html`;
  } catch { return null; }
}
