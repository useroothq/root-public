// Where the CRM and the evidence disagree, per deal on an account (GET-1854). Reads the rows and hands
// them to core's buildCrmDiffers (pure, packages/core/src/services/crmDiffers.mjs), which says what the
// CRM still says and where the truth lives. Served by brief (POST /v2/context) and the full record
// (GET /v2/accounts/:id) so the agent reads the CRM-vs-truth line instead of working it out.
//
// Read as the viewer: the facts, the activity and who left go through the same viewer filters the
// account page reads (loadAccountDealContext, companyFormerPeople). Best effort: any failure is [].

import { buildCrmDiffers, loadDealCandidates, statedReasonFromClaim, LOSS_REASON_STATED_PREFIX, gtmBrain, readContextFromReq } from '@useroothq/core';
import { loadAccountDealContext } from './accountDeals.mjs';
import { companyFormerPeople } from './affiliationsRead.mjs';

/** At most this many deals per account: open ones first, then the most recently closing. */
const MAX_DEALS = 6;
const nameOf = (c) => [c?.first_name, c?.last_name].filter(Boolean).join(' ').trim() || c?.email || null;
const valueOf = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);

/** The competitors the Brain knows, by title and alias. [] on failure. */
async function competitorNames(supabase, workspaceId) {
  const files = await gtmBrain.listFiles(supabase, workspaceId, {}, { folder: 'competitors' }).catch(() => []);
  return (files ?? []).flatMap(f => [String(f.title ?? f.name ?? '').trim(), ...(Array.isArray(f.fields?.aliases) ? f.fields.aliases : [])]).filter(Boolean);
}

/**
 * crm_differs for the CRM deals on one account: [{ deal_id, deal_name, differs: [...] }], only deals
 * where something differs. `only` limits it to one deal id.
 */
export async function accountCrmDiffers(supabase, req, workspaceId, companyId, { only = null } = {}) {
  try {
    if (!companyId) return [];
    const { data: company } = await supabase.from('companies').select('*').eq('workspace_id', workspaceId).eq('id', companyId).maybeSingle();
    if (!company) return [];
    let candidates = await loadDealCandidates(supabase, workspaceId, company.id);
    if (only) candidates = candidates.filter(c => c.dealEntityId === only);
    if (!candidates.length) return [];
    candidates = [...candidates]
      .sort((a, b) => ((a.status ?? 'open') === 'open' ? 0 : 1) - ((b.status ?? 'open') === 'open' ? 0 : 1)
        || String(b.closeDate ?? '').localeCompare(String(a.closeDate ?? '')))
      .slice(0, MAX_DEALS);
    const dealIds = candidates.map(c => c.dealEntityId);

    const [acc, former, names, { data: claimRows }, { data: commitRows }] = await Promise.all([
      loadAccountDealContext(supabase, req, workspaceId, company),
      companyFormerPeople(supabase, workspaceId, company, readContextFromReq(req)).catch(() => new Map()),
      competitorNames(supabase, workspaceId),
      supabase.from('claims').select('id, entity_id, property, value')
        .eq('workspace_id', workspaceId).in('entity_id', dealIds).is('invalid_at', null)
        .or(`property.in.(lost_reason_stated,lost_reason_note,source,lead_source,original_source),property.like.${LOSS_REASON_STATED_PREFIX}%`),
      supabase.from('claims').select('id, entity_id, value, valid_from')
        .eq('workspace_id', workspaceId).eq('entity_id', company.id).is('invalid_at', null)
        .like('property', 'note.%').eq('value->>category', 'our_commitment').limit(50),
    ]);
    const commitFacts = (commitRows ?? []).map(r => ({
      id: r.id, entity_id: r.entity_id, category: r.value?.category ?? 'our_commitment',
      content: r.value?.content ?? '', metadata: r.value?.metadata ?? {}, valid_from: r.valid_from,
    }));
    const extra = new Map(dealIds.map(id => [id, { stated: [] }]));
    for (const r of claimRows ?? []) {
      const e = extra.get(r.entity_id); if (!e) continue;
      if (String(r.property).startsWith(LOSS_REASON_STATED_PREFIX)) { const s = statedReasonFromClaim(r); if (s) e.stated.push(s); }
      else e[r.property] = valueOf(r.value);
    }
    const people = acc.contacts.map(c => ({ id: c.id, name: nameOf(c) }));
    const departed = [...former].map(([person_id, a]) => ({ person_id, left_at: a.ended_at ?? null, source: a.source ?? null }));

    const out = [];
    for (const c of candidates) {
      const e = extra.get(c.dealEntityId) ?? { stated: [] };
      const stated = e.stated.sort((a, b) => String(b.said_at ?? '').localeCompare(String(a.said_at ?? '')))[0] ?? null;
      const differs = buildCrmDiffers({
        deal: {
          id: c.dealEntityId, name: c.name, stage: c.stage, status: c.status ?? 'open', amount: c.value,
          close_date: c.closeDate, currency: null,
          roster: c.roster.map(id => ({ id, name: nameOf(acc.byId.get(id)) })),
          crm_source: e.source ?? e.lead_source ?? e.original_source ?? null,
          crm_lost_reason: e.lost_reason_stated ?? e.lost_reason_note ?? null,
          stated_loss_reason: stated ? { key: stated.kind, competitor: stated.competitor, source_ref: stated.source_ref, said_at: stated.said_at, quote: stated.quote, content: stated.text } : null,
        },
        facts: [...(acc.notes ?? []), ...commitFacts],
        activities: acc.activity,
        departed, people,
        competitorNames: names,
      });
      if (differs.length) out.push({ deal_id: c.dealEntityId, deal_name: c.name ?? null, differs });
    }
    return out;
  } catch (err) {
    console.warn('[crmDiffers]', err?.message ?? err);
    return [];
  }
}

/** The account a focus belongs to: itself for a company, the works_at company for a person. */
export async function accountIdFor(supabase, workspaceId, entity) {
  if (!entity?.id) return null;
  if (entity.type === 'company') return entity.id;
  if (entity.type !== 'person') return null;
  const { data } = await supabase.from('relationships').select('to_entity_id')
    .eq('workspace_id', workspaceId).eq('from_entity_id', entity.id).eq('type', 'works_at').is('valid_to', null).limit(1);
  return data?.[0]?.to_entity_id ?? null;
}
