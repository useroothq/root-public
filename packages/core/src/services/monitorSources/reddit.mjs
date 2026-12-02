// Reddit as a monitor source (GET-1261): new posts by keyword, optionally inside some subreddits.
//
// Reddit refuses its public JSON to servers (403 from datacenter addresses, and from most others since
// 2025), so this reads the Data API with an app-only token: REDDIT_CLIENT_ID and REDDIT_CLIENT_SECRET
// from a Reddit app (reddit.com/prefs/apps). No keys, no call: the run says "reddit_not_connected".
// Posts only for now; comments are a later pass.

const TOKEN_URL = 'https://www.reddit.com/api/v1/access_token';
const API = 'https://oauth.reddit.com';
const UA = 'server:ownable-monitor:1.0 (Root signal monitors)';
const TEXT_CHARS = 4000;

let cached = null;   // { token, until, id }

/** Forget the cached token (tests, and a key change). */
export function resetRedditToken() { cached = null; }

/** The listing to read for a monitor: `{ path, params }`. Pure. */
export function redditQuery({ keywords = [], subreddits = [] } = {}) {
  const subs = subreddits.filter(Boolean);
  if (!keywords.length) return { path: `/r/${subs.join('+')}/new`, params: { limit: '100' } };
  const q = keywords.map(k => `"${String(k).replace(/"/g, '')}"`).join(' OR ');
  const params = { q, sort: 'new', t: 'week', limit: '100', type: 'link' };
  if (!subs.length) return { path: '/search', params };
  return { path: `/r/${subs.join('+')}/search`, params: { ...params, restrict_sr: '1' } };
}

/** A Reddit listing as findings, newest first, only those after `since` (ISO). Pure. */
export function redditFindings(listing, { since = null } = {}) {
  const after = since ? Date.parse(since) : null;
  const out = [];
  for (const c of listing?.data?.children ?? []) {
    const d = c?.data;
    if (!d?.name || !d.permalink || !Number.isFinite(Number(d.created_utc))) continue;
    const at = Number(d.created_utc) * 1000;
    if (after != null && Number.isFinite(after) && at <= after) continue;
    if (d.over_18 || d.removed_by_category) continue;
    out.push({
      source: 'reddit',
      id: String(d.name),
      url: `https://www.reddit.com${d.permalink}`,
      title: String(d.title ?? '').slice(0, 300),
      text: String(d.selftext ?? '').slice(0, TEXT_CHARS),
      author: d.author && d.author !== '[deleted]' ? String(d.author) : null,
      where: d.subreddit ? `r/${d.subreddit}` : 'Reddit',
      comments: Number.isFinite(Number(d.num_comments)) ? Number(d.num_comments) : null,
      created_at: new Date(at).toISOString(),
    });
  }
  return out.sort((a, b) => b.created_at.localeCompare(a.created_at));
}

async function appToken({ env, fetch }) {
  const id = env.REDDIT_CLIENT_ID;
  const secret = env.REDDIT_CLIENT_SECRET;
  if (!id || !secret) return null;
  if (cached && cached.id === id && cached.until > Date.now() + 60_000) return cached.token;
  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded', 'User-Agent': UA },
    body: 'grant_type=client_credentials',
  });
  if (!res?.ok) throw new Error(`reddit_token_failed: ${res?.status ?? ''}`.trim());
  const body = await res.json();
  if (!body?.access_token) throw new Error('reddit_token_failed');
  cached = { token: body.access_token, until: Date.now() + (Number(body.expires_in) || 3600) * 1000, id };
  return cached.token;
}

/**
 * New posts for a monitor -> { ok: true, findings } | { ok: false, reason }. `since` is the cursor
 * (the newest post the last run saw). `fetch` and `env` are injectable for tests.
 */
export async function fetchRedditFindings(cfg, { since = null, env = process.env, fetch = globalThis.fetch } = {}) {
  if (!env.REDDIT_CLIENT_ID || !env.REDDIT_CLIENT_SECRET) return { ok: false, reason: 'reddit_not_connected' };
  try {
    const token = await appToken({ env, fetch });
    const { path, params } = redditQuery(cfg);
    const res = await fetch(`${API}${path}?${new URLSearchParams({ ...params, raw_json: '1' })}`, {
      headers: { Authorization: `Bearer ${token}`, 'User-Agent': UA },
    });
    if (res?.status === 401) { cached = null; return { ok: false, reason: 'reddit_auth_failed' }; }
    if (res?.status === 429) return { ok: false, reason: 'reddit_rate_limited' };
    if (!res?.ok) return { ok: false, reason: `reddit_failed: ${res?.status ?? ''}`.trim() };
    return { ok: true, findings: redditFindings(await res.json(), { since }) };
  } catch (err) {
    return { ok: false, reason: String(err?.message ?? err).slice(0, 200) };
  }
}
