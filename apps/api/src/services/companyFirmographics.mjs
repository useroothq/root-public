// Company firmographics from Apollo's organization enrichment: the fetch and the keyword clean-up
// companyEnrich.mjs uses. The scorecard's company features (`industry`, `employee_count`,
// `keywords`, `description`) come from here; `keywords` is what most ICP signals read.
//
// COST: Apollo's organization enrichment is domain-based and does NOT consume email
// credits — it is the same data their people-search already returns nested under
// `organization`. The one-off backfill that also lived here had no caller and was removed (GET-1765).

const APOLLO_ORG = 'https://api.apollo.io/api/v1/organizations/enrich';

// Apollo hands keywords back as an array of short tag strings. Cap the list: a company
// with 60 keywords contributes nothing more than one with 25, and the `contains_any`
// rules match against the joined text either way.
export function normKeywords(raw) {
  if (!Array.isArray(raw)) return null;
  const out = [...new Set(raw.map(k => String(k ?? '').trim()).filter(Boolean))].slice(0, 40);
  return out.length ? out : null;
}

export async function fetchOrg(domain, apiKey) {
  const url = `${APOLLO_ORG}?domain=${encodeURIComponent(domain)}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-cache', 'x-api-key': apiKey },
  });
  if (res.status === 429) return { rateLimited: true };
  if (!res.ok) return { error: `${res.status}` };
  const j = await res.json().catch(() => null);
  return { org: j?.organization ?? null };
}
