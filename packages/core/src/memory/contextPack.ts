/**
 * A call's context pack (GET-1147, for the router; GET-1152 memory): who "we" are and who the outside
 * people on the call are, before anything is extracted. Code only, no model call, no new table.
 *
 *   owner.businesses   this workspace's own company with its own domains, confirmed. Other businesses
 *                      the owner runs come from confirmed facts when there are any (none are stored yet).
 *   owner.teammates    every seat, with their known addresses (login, connected mailboxes, personal ones
 *                      included: getInternalIdentities, the set the router already uses) and the names
 *                      they are heard as (aliases on their internal records).
 *   owner.ourNames     the workspace's name, the aliases stored on the workspace record (its known
 *                      mishearings) and the names the caller passes.
 *   people             one profile line per participant (buildRecordProfile, the corpus-aware one) plus
 *                      what they are to us (their pipeline stage). Only records the owner may see:
 *                      someone else's personal record is left out, never described.
 *
 * Cheap on purpose: two rounds of batched queries plus one pool load, however many participants.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { getInternalIdentities, TEAM_USER_ID, ownSideMatch, type MemberIdentity } from '../db/teamMembers.js';
import { loadResolutionPool } from './store.js';

export interface ContextPackParticipant { contactId?: string | null; name?: string | null; email?: string | null }

export interface ContextPack {
  owner: {
    name: string | null;
    aliases: string[];
    businesses: { company: string; domains: string[]; role: string | null; colleagues: string[]; confirmed: boolean }[];
    teammates: { name: string | null; emails: string[]; aliases: string[] }[];
    ourNames: string[];
  };
  people: { contactId: string; line: string }[];
}

/** What a pipeline stage says someone is to us, in a word or two. */
const STAGE_WORDS: Record<string, string> = {
  identified: 'lead', aware: 'lead', connected: 'connection', interested: 'prospect', evaluating: 'prospect in evaluation',
  client: 'customer', customer: 'customer', churned: 'former customer', lost: 'lost deal',
};

const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
const uniq = <T>(xs: T[]) => [...new Set(xs)];
const one = <T>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);

export async function contextPackForCall(
  supabase: SupabaseClient, workspaceId: string,
  input: { ownerUserId: string | null; participants?: ContextPackParticipant[]; ourNames?: string[] },
): Promise<ContextPack> {
  const participants = input.participants ?? [];
  const emails = uniq(participants.map(p => str(p.email)?.toLowerCase()).filter((x): x is string => !!x));

  // Round 1: the workspace, its seats, their identities and internal records, own domains, and
  // participants known only by address.
  const [ws, members, identities, domains, internal, byEmail, selfEntity] = await Promise.all([
    supabase.from('workspaces').select('name').eq('id', workspaceId).maybeSingle(),
    supabase.from('workspace_members').select('user_id, role, users:user_id(name, email)').eq('workspace_id', workspaceId),
    getInternalIdentities(supabase, workspaceId).catch(() => []),
    supabase.from('workspace_own_domains').select('domain').eq('workspace_id', workspaceId),
    supabase.from('claims').select('entity_id, value').eq('workspace_id', workspaceId).eq('property', TEAM_USER_ID).is('invalid_at', null),
    emails.length
      ? supabase.from('entity_identifiers').select('entity_id, value').eq('workspace_id', workspaceId).eq('kind', 'email').in('value', emails)
      : Promise.resolve({ data: [] as { entity_id: string; value: string }[] }),
    supabase.from('entities').select('id').eq('workspace_id', workspaceId).eq('type', 'workspace').limit(1).maybeSingle(),
  ]);

  const memberRows = ((members.data ?? []) as { user_id: string; role?: string | null; users?: unknown }[]).map(m => {
    const u = one(m.users as { name?: string | null; email?: string | null } | { name?: string | null; email?: string | null }[]);
    return { userId: m.user_id, role: str(m.role), name: str(u?.name), email: str(u?.email)?.toLowerCase() ?? null };
  });
  // Each seat's internal records (a member can have more than one: work and personal).
  const internalOf = new Map<string, string[]>();
  for (const c of (internal.data ?? []) as { entity_id: string; value: unknown }[]) {
    const uid = typeof c.value === 'string' ? c.value : str((c.value as { user_id?: string } | null)?.user_id);
    if (uid) internalOf.set(uid, [...(internalOf.get(uid) ?? []), c.entity_id]);
  }
  // A participant who is one of our members, under another address or by their full name
  // (GET-1159), is us: never described as an outside person, and their record's aliases are the
  // member's. A looser likeness is only proposed, in Routing.
  const ids = identities as { ownerUserId: string; kind: string; value: string }[];
  const matchable: MemberIdentity[] = memberRows.map(m => ({
    userId: m.userId, name: m.name,
    emails: uniq([...(m.email ? [m.email] : []), ...ids.filter(i => i.ownerUserId === m.userId && i.kind === 'email').map(i => i.value)]),
  }));
  const ownEmails = new Set<string>();
  for (const p of participants) {
    const m = ownSideMatch({ name: p.name, email: p.email }, matchable);
    if (!m || m.how === 'fuzzy') continue;
    const cid = str(p.contactId);
    if (cid) internalOf.set(m.userId, uniq([...(internalOf.get(m.userId) ?? []), cid]));
    const e = str(p.email)?.toLowerCase();
    if (e) ownEmails.add(e);
  }
  const selfId = (selfEntity.data as { id?: string } | null)?.id ?? null;
  const internalIds = new Set([...internalOf.values()].flat());
  const participantIds = uniq([
    ...participants.map(p => str(p.contactId)).filter((x): x is string => !!x),
    ...((byEmail.data ?? []) as { entity_id: string; value: string }[]).filter(r => !ownEmails.has(r.value)).map(r => r.entity_id),
  ]).filter(id => !internalIds.has(id));

  // Round 2: aliases of us and our people, the participants' profiles (with what is on file about
  // them, and the owner's privacy applied), and their stages.
  const aliasIds = uniq([...(selfId ? [selfId] : []), ...internalIds]);
  const [aliases, pool, stages] = await Promise.all([
    aliasIds.length
      ? supabase.from('entity_aliases').select('entity_id, spoken').eq('workspace_id', workspaceId).in('entity_id', aliasIds).limit(500)
      : Promise.resolve({ data: [] as { entity_id: string; spoken: string }[] }),
    participantIds.length
      ? loadResolutionPool(supabase, workspaceId, { names: [], scopeEntityIds: [], ownerUserId: input.ownerUserId, entityIds: participantIds })
      : Promise.resolve({ profiles: [], aliases: [], truncatedNames: [] }),
    participantIds.length
      ? supabase.from('claims').select('entity_id, value').eq('workspace_id', workspaceId).eq('property', 'pipeline_stage').is('invalid_at', null).in('entity_id', participantIds)
      : Promise.resolve({ data: [] as { entity_id: string; value: unknown }[] }),
  ]);
  const aliasesOf = (ids: string[]) => uniq(((aliases.data ?? []) as { entity_id: string; spoken: string }[])
    .filter(a => ids.includes(a.entity_id)).map(a => a.spoken).filter(Boolean));

  const wsName = str((ws.data as { name?: string } | null)?.name);
  const ownDomains = uniq(((domains.data ?? []) as { domain: string }[]).map(d => String(d.domain).toLowerCase()));
  const teammates = memberRows.map(m => ({
    name: m.name,
    emails: uniq([...(m.email ? [m.email] : []), ...identities.filter(i => i.ownerUserId === m.userId && i.kind === 'email').map(i => i.value)]),
    aliases: aliasesOf(internalOf.get(m.userId) ?? []),
  }));
  const me = memberRows.find(m => m.userId === input.ownerUserId) ?? null;
  const ourNames = uniq([...(wsName ? [wsName] : []), ...(selfId ? aliasesOf([selfId]) : []), ...(input.ourNames ?? []).map(str).filter((x): x is string => !!x)]);

  const businesses: ContextPack['owner']['businesses'] = wsName
    ? [{ company: wsName, domains: ownDomains, role: me?.role ?? null, colleagues: memberRows.filter(m => m.userId !== input.ownerUserId).map(m => m.name).filter((x): x is string => !!x), confirmed: true }]
    : [];
  // TODO(GET-1147): the owner's other businesses, from confirmed facts, once the "You" file stores them.

  const stageOf = new Map(((stages.data ?? []) as { entity_id: string; value: unknown }[]).map(s => [s.entity_id, str(s.value)]));
  const byId = new Map(pool.profiles.map(p => [p.id, p]));
  const people = participantIds.flatMap((id) => {
    const p = byId.get(id);
    // Not on file, or someone else's personal record: nothing is said about it.
    if (!p || p.private || p.kind !== 'person') return [];
    const stage = stageOf.get(id);
    const to = stage ? STAGE_WORDS[stage] ?? stage : null;
    return [{ contactId: id, line: to ? `${p.line} · ${to}` : p.line }];
  });

  return {
    owner: { name: me?.name ?? null, aliases: me ? aliasesOf(internalOf.get(me.userId) ?? []) : [], businesses, teammates, ourNames },
    people,
  };
}
