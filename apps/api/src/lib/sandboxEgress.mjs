// Brokered egress for agent-mode sandbox skills.
//
// The container stays --network=none. When a skill declares an egress allowlist, the
// agent gets an http_request tool whose call is made BY THE API — but only to a host on
// the allowlist, and with {{secret:NAME}} placeholders substituted server-side, so a
// credential never enters the container or the model's context. Basic SSRF guards block
// loopback / private / link-local / cloud-metadata targets, and redirects aren't followed
// (a redirect could otherwise bounce to a disallowed or internal host).

const PRIVATE_HOST = /^(localhost|0\.0\.0\.0|127\.|10\.|192\.168\.|169\.254\.|::1$|fc00:|fd00:|fe80:)/i;
const isPrivate172 = (h) => { const m = h.match(/^172\.(\d{1,3})\./); return !!m && +m[1] >= 16 && +m[1] <= 31; };

// A host matches an allowlist entry exactly or as a subdomain ('api.x.com' allows the
// same host; 'x.com' or '*.x.com' also allows 'api.x.com').
export function hostAllowed(host, allow) {
  const h = String(host).toLowerCase();
  return (allow || []).some((raw) => {
    const a = String(raw).toLowerCase().replace(/^\*\./, '');
    return h === a || h.endsWith('.' + a);
  });
}

const MAX_BODY = 40_000;

/** Perform a request on a skill's behalf if its host is allowed. Returns {status,body}
 *  or {error}. `allow` = the skill's egress_hosts, `secrets` = its resolved secrets. */
export async function brokeredHttpRequest({ allow = [], secrets = {}, input = {} }) {
  let u;
  try { u = new URL(String(input.url)); } catch { return { error: 'bad_url' }; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return { error: 'protocol_not_allowed', note: 'only http/https' };
  const host = u.hostname;
  if (PRIVATE_HOST.test(host) || isPrivate172(host)) return { error: 'internal_host_blocked', host };
  if (!hostAllowed(host, allow)) return { error: 'host_not_allowed', host, allowed: allow };

  const sub = (s) => String(s).replace(/\{\{secret:([A-Z0-9_]+)\}\}/g, (_, n) => (secrets[n] ?? ''));
  const method = String(input.method || 'GET').toUpperCase();
  const headers = {};
  for (const [k, v] of Object.entries(input.headers || {})) headers[k] = sub(v);
  const body = input.body != null ? sub(typeof input.body === 'string' ? input.body : JSON.stringify(input.body)) : undefined;

  try {
    const res = await fetch(u.toString(), { method, headers, body, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    const text = (await res.text()).slice(0, MAX_BODY);
    return { status: res.status, headers: Object.fromEntries([...res.headers].slice(0, 20)), body: text };
  } catch (e) {
    return { error: 'request_failed', message: String(e.message || '').slice(0, 200) };
  }
}
