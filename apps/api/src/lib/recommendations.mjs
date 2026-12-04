// Shared read for the Revenue Intelligence Engine's recommendation worklist — the open
// ri_recommendations, with PERSONAL and INTERNAL accounts filtered out and each
// deal/account target enriched with its company name + domain. Used by both the
// /api/recommendations route (the Studio worklist) and the agent's `recommendations`
// tool, so the product and the agent read exactly the same list.

import { getPersonalEntityIds, getInternalEntityIds } from '@useroothq/core';

export async function getVisibleRecommendations(supabase, workspaceId, { category, limit = 100 } = {}) {
  let q = supabase
    .from('ri_recommendations')
    .select('id, category, rec_key, target_type, target_id, text, impact_estimate, priority, evidence, created_at')
    .eq('workspace_id', workspaceId).eq('status', 'open')
    // Learned effectiveness first (what actually converts), recency as the tiebreaker. `priority`
    // is 1.0 for anything without a learned signal yet, so this is recency-order until the loop
    // has data. See effectiveness.mjs / evidence.effectiveness for the "why this ranks here".
    .order('priority', { ascending: false, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(limit);
  if (category) q = q.eq('category', category);
  // Home's recommendations (category 'home', GET-477) live on Home, not in this list.
  else q = q.neq('category', 'home');
  const { data: recs, error } = await q;
  if (error) throw error;

  // Don't surface PERSONAL or INTERNAL accounts — a contact you KNOW (is_personal) or a
  // teammate is not a deal to work. Those are marked on the person, so a company is
  // personal/internal when its contacts are; drop any rec whose target is such a person,
  // or a company that only exists via one.
  const [personalIds, internalIds] = await Promise.all([
    getPersonalEntityIds(supabase, workspaceId).catch(() => []),
    getInternalEntityIds(supabase, workspaceId).catch(() => []),
  ]);
  const excludedPeople = new Set([...(personalIds ?? []), ...(internalIds ?? [])]);
  let excludedCompanies = new Set();
  if (excludedPeople.size) {
    const { data: pc } = await supabase.from('contacts')
      .select('company_id').in('id', [...excludedPeople]).not('company_id', 'is', null);
    excludedCompanies = new Set((pc ?? []).map((c) => c.company_id));
  }
  const visible = (recs ?? []).filter((r) => !excludedPeople.has(r.target_id) && !excludedCompanies.has(r.target_id));

  // Enrich deal/account targets with the company name + domain so the row can name and
  // link to the account.
  const companyIds = [...new Set(visible.filter((r) => r.target_type === 'deal' || r.target_type === 'account').map((r) => r.target_id))];
  const byId = new Map();
  if (companyIds.length) {
    const { data: cos } = await supabase.from('companies').select('id, name, domain').in('id', companyIds);
    for (const c of cos ?? []) byId.set(c.id, c);
  }
  return visible.map((r) => {
    const co = byId.get(r.target_id);
    return { ...r, company_name: co?.name ?? null, domain: co?.domain ?? null };
  });
}
