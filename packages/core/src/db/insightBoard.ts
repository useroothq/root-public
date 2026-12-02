import type { SupabaseClient } from '@supabase/supabase-js';
import { getInternalEntityIds, getInternalIdentities } from './teamMembers.js';
import { loadOwnDomains } from './workspaceDomains.js';
import { emailDomain, isFreeEmailDomain } from '../utils/identity.js';

// What is left of the Insights board (retired for Pulse tags, GET-1298; its code removed in
// GET-1482): who on our side is speaking, the company names evidence lines show, and the sorter's
// "not an insight" marker that older rows still carry.

/** The sorter's escape hatch: not the customer's own view. Stored as sorted with no button. */
export const NOT_AN_INSIGHT = 'none';

/** Company display names, for the evidence lines. */
export async function companyNames(supabase: SupabaseClient, workspaceId: string, ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const uniq = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += 100) {
    const { data } = await supabase.from('claims').select('entity_id, value')
      .eq('workspace_id', workspaceId).eq('property', 'name').is('invalid_at', null)
      .in('entity_id', uniq.slice(i, i + 100));
    for (const c of (data as { entity_id: string; value: unknown }[] | null) ?? []) {
      if (typeof c.value === 'string' && !out.has(c.entity_id)) out.set(c.entity_id, c.value);
    }
  }
  return out;
}

// ── Whose words: customers only ──────────────────────────────────────────────
// Insights are the customer's voice. A line our own team said on a call — a founder describing
// their own doubts, a rep's pitch — is not a customer insight however it was filed, and it must not
// be ranked, summarised or quoted as one.
//
// Speakers arrive as a name ("Marten Oakshaw"), sometimes an email, and on older insights as the
// meeting's title ("Networking Call between Theo Bramwell and Marten Oakshaw"). Team members are
// often known only by their login email, so matching the internal ENTITIES alone misses them: the
// member's own name, from their seat, is what the transcript actually says.

export interface InternalSpeakers { ids: Set<string>; names: Set<string>; emails: Set<string>; domains: Set<string> }

const normName = (s: string | null | undefined) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

export async function loadInternalSpeakers(supabase: SupabaseClient, workspaceId: string): Promise<InternalSpeakers> {
  const [identities, entityIds, ownDomains] = await Promise.all([
    getInternalIdentities(supabase, workspaceId).catch(() => []),
    getInternalEntityIds(supabase, workspaceId).catch(() => new Set<string>()),
    loadOwnDomains(supabase, workspaceId).catch(() => new Set<string>()),
  ]);
  const emails = new Set(identities.filter(i => i.kind === 'email').map(i => i.value.toLowerCase()));
  const names = new Set(identities.map(i => normName(i.label)).filter(n => n.length >= 3));
  const domains = new Set(ownDomains);
  // A member's corporate address names the company's domain even before anyone registered it.
  for (const e of emails) { const d = emailDomain(e); if (d && !isFreeEmailDomain(d)) domains.add(d); }

  const ids = new Set(entityIds);
  if (emails.size) {
    const { data } = await supabase.from('entity_identifiers').select('entity_id')
      .eq('workspace_id', workspaceId).eq('kind', 'email').in('value', [...emails]);
    for (const r of (data as { entity_id: string }[] | null) ?? []) ids.add(r.entity_id);
  }
  if (ids.size) {
    const list = [...ids];
    for (let i = 0; i < list.length; i += 100) {
      const { data } = await supabase.from('claims').select('entity_id, property, value')
        .eq('workspace_id', workspaceId).in('entity_id', list.slice(i, i + 100)).in('property', ['name', 'first_name', 'last_name']).is('invalid_at', null);
      const parts = new Map<string, Record<string, string>>();
      for (const c of (data as { entity_id: string; property: string; value: unknown }[] | null) ?? []) {
        if (typeof c.value !== 'string') continue;
        const m = parts.get(c.entity_id) ?? {}; m[c.property] = c.value; parts.set(c.entity_id, m);
      }
      for (const m of parts.values()) {
        const full = normName(m.name || [m.first_name, m.last_name].filter(Boolean).join(' '));
        if (full.length >= 3) names.add(full);
      }
    }
  }
  return { ids, names, emails, domains };
}

/** Did one of our own people say this? */
export function isInternalSpeaker(
  it: { speaker?: string | null; speaker_id?: string | null; contact_id?: string | null },
  s: InternalSpeakers,
): boolean {
  if (it.speaker_id && s.ids.has(it.speaker_id)) return true;
  if (it.contact_id && s.ids.has(it.contact_id)) return true;
  const sp = normName(it.speaker);
  if (!sp) return false;
  if (s.names.has(sp)) return true;
  if (sp.includes('@')) {
    if (s.emails.has(sp)) return true;
    const d = emailDomain(sp);
    if (d && s.domains.has(d)) return true;
  }
  // A meeting title in the speaker slot that names one of us ("Networking Call between Theo
  // Bramwell and Marten Oakshaw"). Full names only, so a first name shared with a customer
  // ("Ignatius <> Morwenna") is not enough.
  for (const n of s.names) if (n.includes(' ') && sp.includes(n)) return true;
  return false;
}
