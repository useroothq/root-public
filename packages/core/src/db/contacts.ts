import type { SupabaseClient } from '@supabase/supabase-js';
import { isUUID, normaliseLinkedInUrl } from '../utils/identity.js';
import { ALL_PIPELINE_STAGES as VALID_PIPELINE_STAGES } from '../pipeline.js';
import { computeLinkedInChannel } from '../utils/linkedin.js';
import { fetchEntityOverlays, applyContactOverlay } from './entityOverlay.js';
import type { Contact, ContactListItem, ListContactsParams } from '../types.js';

const CONTACT_LIST_SELECT = 'id, email, first_name, last_name, company, job_title, source, icp_fit, icp_score, icp_reasoning, deal_health_score, pipeline_stage, last_activity_at, deal_stage, company_id, linkedin_url, channels, photo_url';

function formatContact(c: Record<string, unknown>): ContactListItem {
  return {
    id: c.id as string,
    email: c.email as string,
    name: [c.first_name, c.last_name].filter(Boolean).join(' ') || null,
    company: (c.company as string) || null,
    company_id: (c.company_id as string) || null,
    title: (c.job_title as string) || null,
    linkedin_url: (c.linkedin_url as string) || null,
    channels: c.channels
      ? { ...(c.channels as Record<string, unknown>), ...((c.channels as Record<string, unknown>).linkedin ? { linkedin: computeLinkedInChannel((c.channels as Record<string, Record<string, unknown>>).linkedin) } : {}) }
      : null,
    icp_fit: (c.icp_fit as string) ?? null,
    icp_score: (c.icp_score as number) ?? null,
    deal_health_score: (c.deal_health_score as number) ?? null,
    pipeline_stage: ((c.pipeline_stage as string) || 'identified') as Contact['pipeline_stage'],
    last_activity_at: (c.last_activity_at as string) || null,
  };
}

export async function listContacts(
  supabase: SupabaseClient,
  workspaceId: string,
  params: ListContactsParams = {},
): Promise<{ contacts: ContactListItem[]; total: number; limit: number; offset: number }> {
  const { search, pipeline_stage, company_id, ids, filter, sort = 'recent', linkedin_url } = params;
  const limitNum = Math.min(params.limit ?? 50, 200);
  const offsetNum = params.offset ?? 0;

  let query = supabase
    .from('contacts')
    .select(CONTACT_LIST_SELECT, { count: 'exact' })
    .eq('workspace_id', workspaceId);

  if (ids?.trim()) {
    const idList = ids.split(',').map(s => s.trim()).filter(Boolean);
    if (idList.length) query = query.in('id', idList);
  }

  if (sort === 'score' || sort === 'deal_health_score' || sort === 'connection_score') {
    query = query.order('deal_health_score', { ascending: false, nullsFirst: false });
  } else if (sort === 'urgency') {
    // Urgency = high-ICP contacts that have gone cold (or were never touched) rank first.
    // ICP score DESC, then oldest/never-touched first within the same ICP tier.
    query = query
      .order('icp_score', { ascending: false, nullsFirst: false })
      .order('last_activity_at', { ascending: true, nullsFirst: true });
  } else {
    query = query.order('last_activity_at', { ascending: false, nullsFirst: false });
  }

  if (search?.trim()) {
    const q = `%${search.trim()}%`;
    // Build OR clauses — also split multi-word queries so "John Smith" matches first_name+last_name
    const parts = search.trim().split(/\s+/).filter(Boolean);
    let orClauses = `email.ilike.${q},first_name.ilike.${q},last_name.ilike.${q},company.ilike.${q}`;
    if (parts.length > 1) {
      for (const part of parts) {
        const pq = `%${part}%`;
        orClauses += `,first_name.ilike.${pq},last_name.ilike.${pq}`;
      }
    }
    query = query.or(orClauses);
  }

  if (linkedin_url?.trim()) {
    const norm = normaliseLinkedInUrl(linkedin_url.trim());
    if (norm) query = query.eq('linkedin_url', norm);
  }

  if (pipeline_stage && (VALID_PIPELINE_STAGES as readonly string[]).includes(pipeline_stage)) {
    query = query.eq('pipeline_stage', pipeline_stage);
  }

  if (company_id && isUUID(company_id)) {
    query = query.eq('company_id', company_id);
  }

  const now = Date.now();
  if (filter === 'hot') {
    query = query
      .gte('last_activity_at', new Date(now - 14 * 86400000).toISOString())
      .gte('deal_health_score', 45);
  } else if (filter === 'engaged') {
    query = query.gte('last_activity_at', new Date(now - 60 * 86400000).toISOString());
  }

  query = query.range(offsetNum, offsetNum + limitNum - 1);

  const { data, error, count } = await query;
  if (error) throw error;

  // Overlay v2 substrate values on top of the v1 rows where claims/identifiers/
  // predictions carry fresher data. Phase 4a — v1 columns remain the fallback.
  const rows = (data || []) as Record<string, unknown>[];
  const overlays = await fetchEntityOverlays(supabase, rows.map(r => r.id as string));

  return {
    contacts: rows.map(r => formatContact(applyContactOverlay(r, overlays.get(r.id as string)))),
    total: count || 0,
    limit: limitNum,
    offset: offsetNum,
  };
}
