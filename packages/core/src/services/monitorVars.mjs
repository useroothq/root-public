// {{finding.*}}: what a monitor found (GET-1261), as a workflow step reads it. Pure and import-free, so the
// step engine (automationRun.mjs) and the monitor runner (monitors.mjs) share it without a cycle.

export const SOURCE_LABEL = { reddit: 'Reddit' };

const clip = (s, n) => { const x = String(s ?? '').replace(/\s+/g, ' ').trim(); return x.length > n ? `${x.slice(0, n)}…` : x; };

/** What a monitor pass hands the AI steps: every post it kept, one block each. Pure. */
export function findingsText(posts = []) {
  if (!posts.length) return 'No new posts.';
  return posts.map((p, i) => [
    `[${i + 1}] ${p.where} · ${p.author ? `u/${p.author}` : 'unknown'} · ${String(p.created_at).slice(0, 16).replace('T', ' ')} UTC${p.comments != null ? ` · ${p.comments} comments` : ''}${p.keyword ? ` · matched "${p.keyword}"` : ''}${p.account ? ` · names our account ${p.account}` : ''}`,
    `Title: ${clip(p.title, 300)}`,
    `Link: ${p.url}`,
    p.text ? `Body: ${clip(p.text, 1200)}` : '',
  ].filter(Boolean).join('\n')).join('\n\n');
}

/** {{findings.count}} and {{findings.list}}: the pass's posts, for a step that only lists them. Pure. */
export function findingsVars(posts) {
  if (!Array.isArray(posts)) return {};
  return {
    'findings.count': String(posts.length),
    'findings.list': posts.map((p, i) => `${i + 1}. ${p.where} · "${clip(p.title, 140)}"\n   ${p.url}`).join('\n'),
  };
}
