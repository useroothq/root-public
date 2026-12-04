import type { SupabaseClient } from '@supabase/supabase-js';
import { getInternalEntityIds, getInternalIdentities } from './teamMembers.js';
import { loadOwnDomains } from './workspaceDomains.js';
import { emailDomain, isFreeEmailDomain } from '../utils/identity.js';

// What is left of the Insights board (retired for Pulse tags, GET-1298; its code removed in
// GET-1482): who on our side is speaking, so an agent-written insight never lands on our own people.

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
