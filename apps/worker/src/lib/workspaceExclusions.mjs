// Workspace-scoped ingestion exclusions (configured via WORKSPACE_EXCLUSIONS_JSON env var).
// Format: { "<workspaceId>": { "domains": ["example.com"], "emails": ["a@b.com"], "names": ["Full Name"] } }
// Used to skip unrelated secondary companies or legacy contacts during both backfill and live sync.

let cachedRaw = null;
let cachedMap = new Map();

function loadExclusionMap() {
  const raw = String(process.env.WORKSPACE_EXCLUSIONS_JSON ?? '').trim();
  if (raw === cachedRaw) return cachedMap;
  cachedRaw = raw;
  const next = new Map();
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        for (const [wsId, rule] of Object.entries(parsed)) {
          if (!rule || typeof rule !== 'object') continue;
          next.set(wsId, {
            domains: new Set((rule.domains ?? []).map((d) => String(d).trim().toLowerCase()).filter(Boolean)),
            emails: new Set((rule.emails ?? []).map((e) => String(e).trim().toLowerCase()).filter(Boolean)),
            names: (rule.names ?? []).map((n) => String(n).trim().toLowerCase()).filter(Boolean),
          });
        }
      }
    } catch (err) {
      console.warn('[workspaceExclusions] invalid WORKSPACE_EXCLUSIONS_JSON:', err?.message || err);
    }
  }
  cachedMap = next;
  return next;
}

export function workspaceExclusionRule(workspaceId) {
  if (!workspaceId) return null;
  return loadExclusionMap().get(String(workspaceId)) ?? null;
}

/**
 * Returns a short reason string if this meeting/email/contact matches a workspace exclusion rule,
 * or null if allowed.
 */
export function matchWorkspaceExclusion(workspaceId, { emails = [], names = [], title = '', domains = [] } = {}) {
  const rule = workspaceExclusionRule(workspaceId);
  if (!rule) return null;

  for (const raw of emails) {
    const em = String(raw ?? '').trim().toLowerCase();
    if (!em || !em.includes('@')) continue;
    if (rule.emails.has(em)) return `excluded_email:${em}`;
    const dom = em.slice(em.lastIndexOf('@') + 1);
    for (const d of rule.domains) {
      if (dom === d || dom.endsWith(`.${d}`)) return `excluded_domain:${d}`;
    }
  }

  for (const rawDom of domains) {
    const dom = String(rawDom ?? '').trim().toLowerCase().replace(/^www\./, '');
    if (!dom) continue;
    for (const d of rule.domains) {
      if (dom === d || dom.endsWith(`.${d}`)) return `excluded_domain:${d}`;
    }
  }

  const haystacks = [
    String(title ?? '').toLowerCase(),
    ...names.map((n) => String(n ?? '').toLowerCase()),
  ].filter(Boolean);

  for (const needle of rule.names) {
    if (needle.length < 3) continue;
    if (haystacks.some((h) => h.includes(needle))) return `excluded_name:${needle}`;
  }

  return null;
}
