// Teammates on a member's own lists (GET-1087). A co-founder is someone you work with, so Home's
// Contacts shows them with their history, the way it shows anyone you talk to. They never reach
// Company Brain: they are not a customer, and the flattened rows the company lists read keep them
// out. You are not on your own list at all.
//
// Read at request time beside the flattened rows, which hold no teammates: the team is a handful
// of people, and every other reader of those rows (accounts, ICP, deals, signals) stays as it is.

import { getInternalEntityIds, getInternalIdentities, TEAM_USER_ID } from '@useroothq/core';

/** The internal people that are someone else on the team: the viewer's own records are not. Pure. */
export function othersOnTeam(internal, own) {
  return [...internal].filter(id => !own.has(id));
}

/** Whether a teammate row answers a search the way the list's own search does. Pure. */
export function matchesTerm(row, term) {
  const t = String(term ?? '').trim().toLowerCase();
  if (!t) return true;
  return [row.name, row.email, row.company_name].some(v => String(v ?? '').toLowerCase().includes(t));
}

/** The viewer's own records: their member user id on the record, or one of their addresses. */
export async function viewerOwnIds(supabase, workspaceId, userId, internal) {
  const own = new Set();
  if (!userId || !internal.size) return own;
  const ids = [...internal];
  const { data: tagged } = await supabase.from('claims').select('entity_id, value')
    .eq('workspace_id', workspaceId).eq('property', TEAM_USER_ID).in('entity_id', ids).is('invalid_at', null);
  for (const r of tagged ?? []) if ((r.value?.value ?? r.value) === userId) own.add(r.entity_id);
  const mine = (await getInternalIdentities(supabase, workspaceId).catch(() => []))
    .filter(i => i.ownerUserId === userId && i.kind === 'email').map(i => i.value);
  if (mine.length) {
    const { data: byEmail } = await supabase.from('entity_identifiers').select('entity_id')
      .eq('workspace_id', workspaceId).eq('kind', 'email').eq('status', 'active').in('value', mine);
    for (const r of byEmail ?? []) if (internal.has(r.entity_id)) own.add(r.entity_id);
  }
  return own;
}

/** The viewer's teammates as Home's Contacts rows (the flattened row's shape), newest activity first. */
export async function teammateRows(supabase, workspaceId, userId, { term = '' } = {}) {
  const internal = await getInternalEntityIds(supabase, workspaceId).catch(() => new Set());
  const ids = othersOnTeam(internal, await viewerOwnIds(supabase, workspaceId, userId, internal));
  if (!ids.length) return [];
  const { data } = await supabase.from('contacts')
    .select('id, first_name, last_name, email, job_title, company, company_id, pipeline_stage, last_activity_at')
    .eq('workspace_id', workspaceId).in('id', ids);
  return (data ?? []).map(c => ({
    entity_id: c.id, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || c.email || null,
    email: c.email ?? null, job_title: c.job_title ?? null, company_id: c.company_id ?? null,
    company_name: c.company ?? null, stage: c.pipeline_stage ?? null, icp_score: null,
    last_activity_at: c.last_activity_at ?? null,
  })).filter(r => matchesTerm(r, term))
    .sort((a, b) => String(b.last_activity_at ?? '').localeCompare(String(a.last_activity_at ?? '')));
}
