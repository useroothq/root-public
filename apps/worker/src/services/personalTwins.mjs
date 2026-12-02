// One person on two personal mailboxes, filed twice anyway (GET-1087). resolveContact attaches a
// second Gmail to the person already there, but two reads at once (the sync beside the regular
// mail or calendar scan) can each miss the other's fresh record. This catches whatever got through,
// by the same rule: one full name, nobody else of that name, and personal mailboxes on every record.
// A work address anywhere means a person decides, as before.

import { mergeEntities } from '@useroothq/core';
import { sameFreeMailPerson, emailDomain } from '../utils/identityMatch.mjs';

/** Groups of person ids to merge, oldest first in each. Pure. `people`: { id, first_name, last_name, created_at, emails[] }. */
export function personalTwins(people) {
  const byName = new Map();
  for (const p of people) {
    const first = String(p.first_name ?? '').trim().toLowerCase();
    const last = String(p.last_name ?? '').trim().toLowerCase();
    if (!first || !last) continue;
    const key = `${first} ${last}`;
    (byName.get(key) ?? byName.set(key, []).get(key)).push(p);
  }
  const groups = [];
  for (const group of byName.values()) {
    if (group.length < 2) continue;
    const domains = group.flatMap(p => (p.emails ?? []).map(emailDomain).filter(Boolean));
    if (!domains.length || !group.every(p => p.emails?.length)) continue;
    if (!sameFreeMailPerson(domains, domains[0])) continue;
    groups.push([...group].sort((a, b) => String(a.created_at).localeCompare(String(b.created_at))).map(p => p.id));
  }
  return groups;
}

/** Merge a workspace's personal-mailbox twins into the oldest record. Returns how many were merged away. */
export async function mergePersonalTwins(supabase, workspaceId) {
  const { data: people } = await supabase.from('contacts')
    .select('id, first_name, last_name, created_at').eq('workspace_id', workspaceId)
    .not('first_name', 'is', null).not('last_name', 'is', null).limit(20000);
  const names = new Map();
  for (const p of people ?? []) {
    const key = `${String(p.first_name).trim().toLowerCase()} ${String(p.last_name).trim().toLowerCase()}`;
    names.set(key, (names.get(key) ?? 0) + 1);
  }
  const twins = (people ?? []).filter(p => names.get(`${String(p.first_name).trim().toLowerCase()} ${String(p.last_name).trim().toLowerCase()}`) > 1);
  if (!twins.length) return 0;
  const { data: idents } = await supabase.from('entity_identifiers').select('entity_id, value')
    .eq('workspace_id', workspaceId).eq('kind', 'email').eq('status', 'active').in('entity_id', twins.map(p => p.id));
  const emails = new Map();
  for (const r of idents ?? []) (emails.get(r.entity_id) ?? emails.set(r.entity_id, []).get(r.entity_id)).push(r.value);
  let merged = 0;
  for (const [keep, ...drop] of personalTwins(twins.map(p => ({ ...p, emails: emails.get(p.id) ?? [] })))) {
    for (const d of drop) {
      await mergeEntities(supabase, workspaceId, keep, d, { matchedKind: 'name', reason: 'duplicate_sweep', confidence: 0.9, actor: 'personal_twins' });
      await supabase.from('entity_list_rows').delete().eq('workspace_id', workspaceId).eq('entity_id', d).then(() => {}, () => {});
      merged++;
    }
  }
  return merged;
}
