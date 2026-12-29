import { isGenericSpeaker } from '../memory/lines.js';
import type { SupabaseClient } from '@supabase/supabase-js';
import { getOrCreateEntity } from './entities.js';
import { assertClaims } from './claims.js';
import { isFreeEmailDomain } from '../utils/identity.js';

// Team members are the humans seated on the workspace — the operators, not the
// market. A person who is on your team must never be treated as a prospect: no
// ICP score, no lead list, no outreach. But they still get a fully resolved
// record (their meeting notes, their activity) like any other account.
//
// The signal of truth is the workspace itself. Anyone whose login email is a
// workspace member is internal. We recognise this automatically — flip a matching
// account to internal — rather than asking anyone to tag people by hand.
//
// "internal" is stored as an asserted claim (`is_internal = true`) on the person
// entity. Asserted claims are sticky: the derivation engine never overwrites them
// (see recomputeClaim), so the flag survives every re-derivation. This mirrors the
// buying_role precedent — a declared fact that wins over inference.

export const IS_INTERNAL = 'is_internal';
// Which workspace member this internal entity IS (the member's user id). Lets us
// answer "this internal account = teammate X" and is the seed for attribution.
export const TEAM_USER_ID = 'team_user_id';

/** An identity (email or LinkedIn) that belongs to a team member. */
export interface InternalIdentity {
  ownerUserId: string;
  kind: 'email' | 'linkedin_url';
  value: string;
  label: string | null;   // the member's name, for display
}

/**
 * Every identity that belongs to a team member: their login email, the address
 * of any mailbox they connected (Gmail/SMTP), and any LinkedIn account they own.
 * Each identity carries the member's user id so a touch through it can later be
 * attributed to the right rep. This is the full "internal identity set".
 */
export async function getInternalIdentities(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<InternalIdentity[]> {
  const [members, mailboxes, linkedins, extra] = await Promise.all([
    supabase.from('workspace_members').select('user_id, users:user_id(email, name)').eq('workspace_id', workspaceId),
    supabase.from('workflow_provider_connections').select('owner_user_id, account_email').eq('workspace_id', workspaceId),
    supabase.from('workspace_linkedin_connections').select('owner_user_id, linkedin_profile_url, linkedin_name, label').eq('workspace_id', workspaceId),
    // A member's other addresses (GET-1159, GET-1228): confirmed as "Me" or a teammate, or the same
    // full name on a personal address. Read beside logins and mailboxes; no table yet: none.
    Promise.resolve(supabase.from('member_addresses').select('user_id, email').eq('workspace_id', workspaceId))
      .then(r => r, () => ({ data: [] as { user_id: string; email: string }[] })),
  ]);

  const out: InternalIdentity[] = [];
  const seen = new Set<string>(); // dedupe on kind+value

  const add = (ownerUserId: string | null | undefined, kind: 'email' | 'linkedin_url', raw: string | null | undefined, label: string | null) => {
    if (!ownerUserId || !raw) return;
    const value = kind === 'email' ? raw.trim().toLowerCase() : raw.trim();
    if (!value) return;
    const key = `${kind}:${value}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ ownerUserId, kind, value, label });
  };

  for (const row of (members.data as { user_id: string; users?: { email?: string; name?: string } | { email?: string; name?: string }[] }[]) ?? []) {
    const u = Array.isArray(row.users) ? row.users[0] : row.users;
    add(row.user_id, 'email', u?.email, u?.name ?? null);
  }
  for (const row of (mailboxes.data as { owner_user_id?: string; account_email?: string }[]) ?? []) {
    add(row.owner_user_id, 'email', row.account_email, null);
  }
  for (const row of ((extra as { data?: { user_id?: string; email?: string }[] | null }).data ?? [])) {
    add(row.user_id, 'email', row.email, null);
  }
  for (const row of (linkedins.data as { owner_user_id?: string; linkedin_profile_url?: string; linkedin_name?: string; label?: string }[]) ?? []) {
    add(row.owner_user_id, 'linkedin_url', row.linkedin_profile_url, row.label ?? row.linkedin_name ?? null);
  }
  return out;
}

// ── Is this person one of us? (GET-1159) ────────────────────────────────────────────────────────
// A member's second address (a personal one on another domain) used to read as an outside person:
// the founder's own contact sat in Routing as "Auto · Prospect". An address on file for a member
// (login, mailbox, or one confirmed as "Me") is them. An exact full-name match is them too, for
// deciding who is outside, and is shown to be confirmed; anything looser only proposes.

/** A member as the matcher sees them: their name and every address on file. */
export interface MemberIdentity { userId: string; name: string | null; emails: string[] }

/** A name for comparing: lowercase, accents and punctuation gone, single spaces. Pure. */
export function normalizePersonName(s: string | null | undefined): string {
  const FOLD: Record<string, string> = { ø: 'o', æ: 'ae', œ: 'oe', ß: 'ss', đ: 'd', ł: 'l', þ: 'th' };
  return String(s ?? '').toLowerCase().replace(/[øæœßđłþ]/g, c => FOLD[c] ?? c).normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

/**
 * Whether this person is one of our members (pure). 'address': an address on file for them, certain.
 * 'name': the same full name, two words or more, treated as ours but shown to be confirmed.
 * 'fuzzy': first and last name match with something between, or the same first name and the same
 * address before the @ — only ever proposed. Null otherwise.
 */
export function ownSideMatch(
  person: { name?: string | null; email?: string | null },
  members: MemberIdentity[],
): { userId: string; how: 'address' | 'name' | 'fuzzy' } | null {
  const email = String(person.email ?? '').trim().toLowerCase();
  if (email) {
    const m = members.find(x => x.emails.includes(email));
    if (m) return { userId: m.userId, how: 'address' };
  }
  const name = normalizePersonName(person.name);
  const words = name.split(' ').filter(Boolean);
  if (words.length >= 2) {
    const exact = members.find(x => { const n = normalizePersonName(x.name); return n.split(' ').length >= 2 && n === name; });
    if (exact) return { userId: exact.userId, how: 'name' };
    // An account name that is a login handle ("renashby"), or no name and a login that spells it
    // (renashby@…), is the same full name written as one word (GET-1166). Short ones are too loose.
    const squashed = words.join('');
    if (squashed.length >= 8) {
      const handle = members.find(x => {
        const n = normalizePersonName(x.name);
        const handles = [...(n && !n.includes(' ') ? [n] : []), ...x.emails.map(e => normalizePersonName(e.split('@')[0]).replace(/ /g, ''))];
        return handles.includes(squashed);
      });
      if (handle) return { userId: handle.userId, how: 'name' };
    }
  }
  const local = email.split('@')[0] ?? '';
  for (const m of members) {
    const mw = normalizePersonName(m.name).split(' ').filter(Boolean);
    if (mw.length < 2 || !words.length) continue;
    const ends = words.length >= 2 && words[0] === mw[0] && words[words.length - 1] === mw[mw.length - 1];
    const sameLocal = !!local && words[0] === mw[0] && m.emails.some(e => e.split('@')[0] === local);
    if (ends || sameLocal) return { userId: m.userId, how: 'fuzzy' };
  }
  return null;
}

/** Every member with their name and addresses (getInternalIdentities, grouped). */
export async function loadMemberIdentities(supabase: SupabaseClient, workspaceId: string): Promise<MemberIdentity[]> {
  const ids = await getInternalIdentities(supabase, workspaceId);
  const by = new Map<string, MemberIdentity>();
  for (const i of ids) {
    const m = by.get(i.ownerUserId) ?? { userId: i.ownerUserId, name: null, emails: [] };
    if (i.kind === 'email' && !m.emails.includes(i.value)) m.emails.push(i.value);
    if (!m.name && i.kind === 'email' && i.label) m.name = i.label;
    by.set(i.ownerUserId, m);
  }
  return [...by.values()];
}

/** Every internal EMAIL address on the workspace (logins + connected mailboxes),
 *  lowercased. Use this to decide if an incoming address is one of ours. */
export async function getInternalEmails(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<string[]> {
  const ids = await getInternalIdentities(supabase, workspaceId);
  return ids.filter(i => i.kind === 'email').map(i => i.value);
}

/** True if this email is one of ours — a member login OR a connected mailbox. */
export async function isEmailInternal(
  supabase: SupabaseClient,
  workspaceId: string,
  email: string | null | undefined,
): Promise<boolean> {
  const target = email?.trim().toLowerCase();
  if (!target) return false;
  const emails = await getInternalEmails(supabase, workspaceId);
  return emails.includes(target);
}

/** Resolve a connected mailbox address to the member who owns it, or null. */
export async function connectedAccountOwnerByEmail(
  supabase: SupabaseClient,
  workspaceId: string,
  email: string | null | undefined,
): Promise<string | null> {
  const target = email?.trim().toLowerCase();
  if (!target) return null;
  const ids = await getInternalIdentities(supabase, workspaceId);
  return ids.find(i => i.kind === 'email' && i.value === target)?.ownerUserId ?? null;
}

/** The member an email belongs to (a login or a connected mailbox), or null. No solo fallback. */
export async function memberUserIdForEmail(
  supabase: SupabaseClient,
  workspaceId: string,
  email: string | null | undefined,
): Promise<string | null> {
  const target = email?.trim().toLowerCase();
  if (!target) return null;
  const byIdentity = await connectedAccountOwnerByEmail(supabase, workspaceId, target);
  if (byIdentity) return byIdentity;
  const { data: users } = await supabase.from('users').select('id').ilike('email', target).limit(5);
  const uids = (users ?? []).map((u: { id: string }) => u.id);
  if (!uids.length) return null;
  const { data: m } = await supabase.from('workspace_members').select('user_id')
    .eq('workspace_id', workspaceId).in('user_id', uids).limit(1);
  return (m?.[0] as { user_id?: string } | undefined)?.user_id ?? null;
}

/**
 * Who owns a call (GET-246, ruled 2026-09-14): the person who set up the meeting — the calendar
 * organizer — when they are on the team, whoever recorded it. Otherwise the teammate whose
 * note-taker recorded it, then the plain meeting-owner chain (which covers a solo workspace).
 */
export async function resolveCallHost(
  supabase: SupabaseClient,
  workspaceId: string,
  call: { organizerEmail?: string | null; recorderEmail?: string | null; recorderUserId?: string | null },
): Promise<string | null> {
  return (await memberUserIdForEmail(supabase, workspaceId, call.organizerEmail))
    || call.recorderUserId
    || (await resolveMeetingOwner(supabase, workspaceId, call.recorderEmail ?? call.organizerEmail ?? null));
}

/** The member each internal person entity IS (its team_user_id claim), keyed by entity id. */
export async function teamUserIdsForEntities(
  supabase: SupabaseClient,
  workspaceId: string,
  entityIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!entityIds.length) return out;
  const { data } = await supabase.from('claims').select('entity_id, value')
    .eq('workspace_id', workspaceId).eq('property', TEAM_USER_ID).in('entity_id', entityIds).is('invalid_at', null);
  for (const r of (data as { entity_id: string; value: unknown }[]) ?? []) {
    if (typeof r.value === 'string' && r.value) out.set(r.entity_id, r.value);
  }
  return out;
}

/**
 * Resolve who ran a meeting to a workspace member's user id — for owner attribution and the call
 * scorecard's rep. Chain: (1) internal-identity mapping (the connected-source email → owner),
 * (2) the host email matching a member's own account email, (3) on a SOLO workspace the sole member
 * is unambiguously the rep. Returns null when a team can't be resolved (leave it unattributed rather
 * than guess). This fixes calls whose host email (e.g. a personal Gmail) differs from the member's
 * login email, which is why plain internal-identity lookup returned null.
 */
export async function resolveMeetingOwner(
  supabase: SupabaseClient,
  workspaceId: string,
  hostEmail: string | null | undefined,
): Promise<string | null> {
  const byIdentity = await connectedAccountOwnerByEmail(supabase, workspaceId, hostEmail);
  if (byIdentity) return byIdentity;

  const target = hostEmail?.trim().toLowerCase();
  if (target) {
    const { data: users } = await supabase.from('users').select('id').ilike('email', target).limit(5);
    const uids = (users ?? []).map((u: { id: string }) => u.id);
    if (uids.length) {
      const { data: m } = await supabase
        .from('workspace_members').select('user_id')
        .eq('workspace_id', workspaceId).in('user_id', uids).limit(1);
      if (m?.[0]?.user_id) return m[0].user_id as string;
    }
  }

  // Solo workspace: exactly one member, so any call they hosted is theirs.
  const { data: members } = await supabase
    .from('workspace_members').select('user_id').eq('workspace_id', workspaceId).limit(2);
  if (members && members.length === 1) return (members[0] as { user_id: string }).user_id;
  return null;
}

/** Resolve a connected LinkedIn account to the member who owns it, or null. */
export async function connectedLinkedinOwner(
  supabase: SupabaseClient,
  workspaceId: string,
  unipileAccountId: string | null | undefined,
): Promise<string | null> {
  if (!unipileAccountId) return null;
  const { data } = await supabase
    .from('workspace_linkedin_connections')
    .select('owner_user_id')
    .eq('workspace_id', workspaceId)
    .eq('unipile_account_id', unipileAccountId)
    .maybeSingle();
  return (data as { owner_user_id?: string } | null)?.owner_user_id ?? null;
}

/** Mark a person entity as internal (an asserted is_internal=true claim), and
 *  optionally record which member it is. Idempotent. */
export async function markEntityInternal(
  supabase: SupabaseClient,
  workspaceId: string,
  entityId: string,
  teamUserId?: string | null,
): Promise<void> {
  // A teammate is not a contact: off the lists now, not at the next crawl (GET-1087).
  await supabase.from('entity_list_rows').delete().eq('workspace_id', workspaceId).eq('entity_id', entityId).then(() => {}, () => {});
  const values: Record<string, unknown> = { [IS_INTERNAL]: true };
  if (teamUserId) values[TEAM_USER_ID] = teamUserId;
  await assertClaims(supabase, workspaceId, entityId, {
    values,
    source: 'team_recognition',
  });
}

/** Manually mark (on=true) or unmark (on=false) a person as a team member. The
 *  human-set counterpart to recogniseTeamMembers' automatic flagging — used by the
 *  Accounts "Mark as team member" action. Sticky asserted claim; unmark invalidates it. */
export async function setEntityInternalManual(
  supabase: SupabaseClient,
  workspaceId: string,
  entityId: string,
  on = true,
): Promise<void> {
  await assertClaims(supabase, workspaceId, entityId, {
    values: { [IS_INTERNAL]: on ? true : null },
    source: 'manual',
  });
}

/** The entity ids on this workspace currently flagged internal. Used to exclude
 *  team members from scoring, lead lists, and outreach. */
export async function getInternalEntityIds(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<Set<string>> {
  const { data, error } = await supabase
    .from('claims')
    .select('entity_id, value')
    .eq('workspace_id', workspaceId)
    .eq('property', IS_INTERNAL)
    .is('invalid_at', null);
  if (error) throw new Error(`failed to load internal entities: ${error.message}`);
  const ids = new Set<string>();
  for (const row of (data as { entity_id: string; value: unknown }[]) ?? []) {
    if (row.value === true) ids.add(row.entity_id);
  }
  return ids;
}

/**
 * Who our side is, to tell our words from the buyer's (GET-1844): every member's name, and every person
 * flagged internal with their name. { names, ids }. A read that fails gives what it has, never throws.
 */
export async function loadOurSide(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<{ names: string[]; ids: string[] }> {
  const members = await loadMemberIdentities(supabase, workspaceId).catch(() => [] as MemberIdentity[]);
  const ids = [...await getInternalEntityIds(supabase, workspaceId).catch(() => new Set<string>())];
  const names = new Set(members.map(m => String(m.name ?? '').trim()).filter(Boolean));
  for (let i = 0; i < ids.length; i += 200) {
    const { data } = await supabase.from('claims').select('entity_id, property, value')
      .eq('workspace_id', workspaceId).is('invalid_at', null).in('entity_id', ids.slice(i, i + 200))
      .in('property', ['first_name', 'last_name', 'name']);
    const parts = new Map<string, Record<string, string>>();
    for (const r of (data as { entity_id: string; property: string; value: unknown }[]) ?? []) {
      const v = r.value && typeof r.value === 'object' && 'value' in (r.value as object) ? (r.value as { value: unknown }).value : r.value;
      if (typeof v !== 'string' || !v.trim()) continue;
      const p = parts.get(r.entity_id) ?? {};
      p[r.property] = v.trim();
      parts.set(r.entity_id, p);
    }
    for (const p of parts.values()) {
      const full = [p.first_name, p.last_name].filter(Boolean).join(' ') || p.name;
      if (full) names.add(full);
    }
  }
  return { names: [...names], ids };
}

/** True if this single entity is flagged internal. */
export async function isEntityInternal(
  supabase: SupabaseClient,
  workspaceId: string,
  entityId: string,
): Promise<boolean> {
  const { data } = await supabase
    .from('claims')
    .select('value')
    .eq('workspace_id', workspaceId)
    .eq('entity_id', entityId)
    .eq('property', IS_INTERNAL)
    .is('invalid_at', null)
    .maybeSingle();
  return (data as { value?: unknown } | null)?.value === true;
}

/**
 * Recognise every team member on this workspace and flag their account as
 * internal. For each member login email we get-or-create the person entity and
 * assert is_internal on it.
 *
 * We CREATE the entity (rather than only flagging pre-existing ones) so a
 * teammate always has a resolved record the moment they are on the workspace.
 * That record is what an internal meeting attaches to (meeting ingestion only
 * resolves contacts that already exist) and what the desktop AIOS pulls internal
 * notes from. The entity is flagged internal, so it is excluded from every GTM
 * surface (scoring, lead lists, outreach) regardless.
 *
 * Idempotent and cheap (workspaces have few members), so it is safe to call at
 * the front of any GTM action and on member-invite as a guard. It also serves as
 * the backfill: the first run flags everyone already in the graph. Returns the
 * number of members recognised this run.
 */
export async function recogniseTeamMembers(
  supabase: SupabaseClient,
  workspaceId: string,
): Promise<number> {
  const identities = await getInternalIdentities(supabase, workspaceId);
  const seenEntities = new Set<string>();
  for (const id of identities) {
    // Each identity (login email, connected mailbox, owned LinkedIn) resolves or
    // creates a person entity; flag it internal and stamp the member it belongs
    // to. Resolving per-identity (rather than one entity per member) means a
    // teammate's alias that landed as its own account still gets flagged, even
    // before any entity-merge.
    const entityId = await getOrCreateEntity(supabase, workspaceId, 'person', [
      { kind: id.kind, value: id.value },
    ]);
    await markEntityInternal(supabase, workspaceId, entityId, id.ownerUserId);
    seenEntities.add(entityId);
  }
  // A teammate's personal address that landed as a contact (GET-1228). Best-effort: recognition stands.
  try { await adoptTeammateAliases(supabase, workspaceId, { apply: true }); }
  catch (err) { console.warn('[teamMembers] teammate aliases skipped:', (err as Error)?.message ?? err); }
  return seenEntities.size;
}

// ── A teammate's other address (GET-1228) ───────────────────────────────────────────────────────
// A member's personal address (a gmx or gmail one they also write from) landed as an outside
// contact: on People, in the graph, a node of their own. Their connected mailboxes never did,
// because every sync drops an address in getInternalIdentities. A teammate's other address joins
// that set too (member_addresses), and the record it made is hidden: internal and the member's
// (is_internal + team_user_id, so lists, scoring and attribution count it as them) and archived
// (entities.status, so the contacts view, People, search and every count leave it out).
//
// Automatic only when certain: the address is on a personal mail domain AND the person's full name
// is a member's (ownSideMatch 'name': the same full name, or the login handle that spells it), or the
// member's stored name is just a first name and the last name is in one of their own addresses.
// A company address never matches on name: two people at two companies can share one.

/** Whether an address is on a personal mail domain (gmail, gmx, web.de, ...). Pure. */
export function isPersonalEmail(email: string | null | undefined): boolean {
  const domain = String(email ?? '').trim().toLowerCase().split('@')[1] ?? '';
  return isFreeEmailDomain(domain);
}

/**
 * The member this personal address belongs to, by name (pure). Null for a company address, an
 * address already on file for a member (that is their own record, not an alias), a partial or
 * looser name, or a name two members share.
 */
export function teammateAliasMatch(
  person: { name?: string | null; email?: string | null },
  members: MemberIdentity[],
): { userId: string; how: 'name' } | null {
  const email = String(person.email ?? '').trim().toLowerCase();
  if (!email || !isPersonalEmail(email)) return null;
  if (members.some(m => m.emails.includes(email))) return null;
  const words = normalizePersonName(person.name).split(' ').filter(Boolean);
  if (words.length < 2) return null;
  const hits = new Set<string>();
  for (const m of members) {
    // Name only: the address is someone else's personal one, so ownSideMatch's address and
    // same-local-part rules have nothing to say here.
    if (ownSideMatch({ name: person.name, email: null }, [m])?.how === 'name') { hits.add(m.userId); continue; }
    // A member stored under a first name only ("ren"): the first name is theirs and the last
    // name is in an address of theirs (renashby@..., ashby.r@...).
    const mw = normalizePersonName(m.name).split(' ').filter(Boolean);
    const last = words[words.length - 1];
    if (mw.length === 1 && words.length === 2 && mw[0] === words[0] && last.length >= 3
      && m.emails.some(e => normalizePersonName(e.split('@')[0]).replace(/ /g, '').includes(last))) hits.add(m.userId);
  }
  return hits.size === 1 ? { userId: [...hits][0], how: 'name' } : null;
}

/** A person as the alias planner reads them. */
export interface AliasCandidate { entityId: string; name: string | null; emails: string[]; rejected?: boolean }
/** One record that is a teammate's other address. */
export interface AliasMatch { entityId: string; userId: string; email: string; name: string | null }

/** Which of these people are a teammate's other address (pure). A record set back as "not a teammate" stays. */
export function planTeammateAliases(people: AliasCandidate[], members: MemberIdentity[]): AliasMatch[] {
  const memberEmails = new Set(members.flatMap(m => m.emails));
  const out: AliasMatch[] = [];
  for (const p of people) {
    if (p.rejected) continue;
    const emails = p.emails.map(e => String(e).trim().toLowerCase()).filter(Boolean);
    // A record with any member address on it is that member's own record, never an alias.
    if (emails.some(e => memberEmails.has(e))) continue;
    for (const email of emails) {
      const m = teammateAliasMatch({ name: p.name, email }, members);
      if (m) { out.push({ entityId: p.entityId, userId: m.userId, email, name: p.name }); break; }
    }
  }
  return out;
}

const ALIAS_MISSING = new Set(['42P01', 'PGRST205']);
const ALIAS_UNKNOWN_COLUMN = new Set(['PGRST204', '42703']);

/**
 * Keep an address as a member's (member_addresses). `source`: 'manual' (someone said so) or
 * 'name_match' (found by name). Without the source column yet (2026_11_08 migration), the row is
 * kept without it. Without the table, nothing is kept.
 */
export async function recordMemberAddress(
  supabase: SupabaseClient,
  workspaceId: string,
  a: { userId: string; email: string; contactId?: string | null; setBy?: string | null; source?: 'manual' | 'name_match' },
): Promise<void> {
  const email = String(a.email ?? '').trim().toLowerCase();
  if (!email.includes('@')) return;
  const row: Record<string, unknown> = { workspace_id: workspaceId, user_id: a.userId, email, contact_id: a.contactId ?? null,
    set_by: a.setBy ?? null, set_at: new Date().toISOString(), source: a.source ?? 'manual' };
  let { error } = await supabase.from('member_addresses').upsert(row, { onConflict: 'workspace_id,email' });
  if (error && ALIAS_UNKNOWN_COLUMN.has(error.code)) {
    const { source: _s, ...older } = row;
    ({ error } = await supabase.from('member_addresses').upsert(older, { onConflict: 'workspace_id,email' }));
  }
  if (error && !ALIAS_MISSING.has(error.code)) throw error;
}

/** Hide a record that is a member's other address: internal, theirs, and archived. Idempotent. */
export async function hideTeammateAlias(supabase: SupabaseClient, workspaceId: string, entityId: string, userId: string): Promise<void> {
  await markEntityInternal(supabase, workspaceId, entityId, userId);
  const { error } = await supabase.from('entities').update({ status: 'archived', updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).eq('id', entityId).eq('type', 'person').eq('status', 'active');
  if (error) throw error;
}

/**
 * "Not a teammate": the record comes back as an outside person. Its addresses stop being the
 * member's, it is no longer internal (asserted false, so the name match never takes it again),
 * and it is active. Idempotent.
 */
export async function restoreTeammateAlias(supabase: SupabaseClient, workspaceId: string, entityId: string): Promise<void> {
  const { error: delError } = await supabase.from('member_addresses').delete().eq('workspace_id', workspaceId).eq('contact_id', entityId);
  if (delError && !ALIAS_MISSING.has(delError.code)) throw delError;
  await assertClaims(supabase, workspaceId, entityId, { values: { [IS_INTERNAL]: false, [TEAM_USER_ID]: null }, source: 'manual' });
  const { error } = await supabase.from('entities').update({ status: 'active', updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId).eq('id', entityId).eq('type', 'person').eq('status', 'archived');
  if (error) throw error;
}

/** The first names worth looking up for each member: their stored name's first word. Pure. */
export function aliasFirstNames(members: MemberIdentity[]): string[] {
  const out = new Set<string>();
  for (const m of members) {
    const raw = String(m.name ?? '').trim().split(/\s+/)[0];
    if (!raw) continue;
    const lower = raw.toLowerCase();
    for (const v of [raw, lower, lower.charAt(0).toUpperCase() + lower.slice(1), raw.toUpperCase()]) out.add(v);
  }
  return [...out];
}

/**
 * The active people on this workspace that are a teammate's other address. Reads only people whose
 * first name is a member's (the first_name claim), so it stays cheap on a large workspace.
 */
export async function findTeammateAliases(
  supabase: SupabaseClient,
  workspaceId: string,
  opts: { members?: MemberIdentity[] } = {},
): Promise<AliasMatch[]> {
  const members = opts.members ?? await loadMemberIdentities(supabase, workspaceId);
  const firsts = aliasFirstNames(members);
  if (!members.length || !firsts.length) return [];
  // One exact read per spelling: a jsonb string compares as written ("Ren"), and an in-list would
  // have its quotes eaten by PostgREST's list syntax. Members are a handful, so these are few.
  const reads = await Promise.all(firsts.map(f => supabase.from('claims').select('entity_id')
    .eq('workspace_id', workspaceId).eq('property', 'first_name').is('invalid_at', null)
    .eq('value', JSON.stringify(f)).limit(2000)));
  const failed = reads.find(r => r.error);
  if (failed?.error) throw new Error(`failed to load names: ${failed.error.message}`);
  const ids = [...new Set(reads.flatMap(r => ((r.data ?? []) as { entity_id: string }[]).map(x => x.entity_id)))];
  if (!ids.length) return [];
  const people = new Map<string, AliasCandidate & { first: string; last: string; active: boolean }>();
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const [ents, claims, idents] = await Promise.all([
      supabase.from('entities').select('id, status, type').eq('workspace_id', workspaceId).in('id', chunk),
      supabase.from('claims').select('entity_id, property, value').eq('workspace_id', workspaceId)
        .in('property', ['first_name', 'last_name', IS_INTERNAL]).in('entity_id', chunk).is('invalid_at', null),
      supabase.from('entity_identifiers').select('entity_id, value').eq('workspace_id', workspaceId)
        .eq('kind', 'email').eq('status', 'active').in('entity_id', chunk),
    ]);
    for (const e of (ents.data ?? []) as { id: string; status: string; type: string }[]) {
      if (e.type === 'person') people.set(e.id, { entityId: e.id, name: null, emails: [], first: '', last: '', active: e.status === 'active' });
    }
    for (const c of (claims.data ?? []) as { entity_id: string; property: string; value: unknown }[]) {
      const p = people.get(c.entity_id);
      if (!p) continue;
      const v = (c.value && typeof c.value === 'object' && 'value' in (c.value as object)) ? (c.value as { value: unknown }).value : c.value;
      if (c.property === 'first_name') p.first = String(v ?? '');
      else if (c.property === 'last_name') p.last = String(v ?? '');
      else if (c.property === IS_INTERNAL && v === false) p.rejected = true;
      else if (c.property === IS_INTERNAL && v === true) p.active = false; // already ours: nothing to do
    }
    for (const r of (idents.data ?? []) as { entity_id: string; value: string }[]) people.get(r.entity_id)?.emails.push(r.value);
  }
  const list = [...people.values()].filter(p => p.active).map(p => ({ ...p, name: `${p.first} ${p.last}`.trim() || null }));
  return planTeammateAliases(list, members);
}

/**
 * Find every record that is a teammate's other address, and (apply) keep the address as theirs and
 * hide the record. Dry run by default: returns what it would change. Idempotent.
 */
export async function adoptTeammateAliases(
  supabase: SupabaseClient,
  workspaceId: string,
  opts: { apply?: boolean; members?: MemberIdentity[] } = {},
): Promise<{ matches: AliasMatch[]; applied: number }> {
  const matches = await findTeammateAliases(supabase, workspaceId, { members: opts.members });
  if (!opts.apply) return { matches, applied: 0 };
  let applied = 0;
  for (const m of matches) {
    await recordMemberAddress(supabase, workspaceId, { userId: m.userId, email: m.email, contactId: m.entityId, source: 'name_match' });
    await hideTeammateAlias(supabase, workspaceId, m.entityId, m.userId);
    applied++;
  }
  return { matches, applied };
}

/** One workspace member as a speaker resolves to them (GET-1807). */
export interface MemberRosterEntry { userId: string; name: string | null; email: string | null }

/** The workspace's members with their names and login emails, for speaker resolution. [] on failure. */
export async function loadMemberRoster(supabase: SupabaseClient, workspaceId: string): Promise<MemberRosterEntry[]> {
  const { data, error } = await supabase.from('workspace_members').select('user_id, users:user_id(name, email)').eq('workspace_id', workspaceId);
  if (error) return [];
  return ((data ?? []) as { user_id: string; users: unknown }[]).map(r => {
    const u = (Array.isArray(r.users) ? r.users[0] : r.users) as { name?: string | null; email?: string | null } | null;
    return { userId: r.user_id, name: u?.name ?? null, email: u?.email ?? null };
  }).filter(m => m.userId);
}

const speakerClean = (v: unknown) => String(v ?? '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9@. ]+/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The member a spoken label names (GET-1807), or null. An email or the full name matches; a first
 * name matches only when exactly one member has it (two Sams stay null). A stand-in label
 * ("Speaker 2") never matches: better no member than the wrong one. Pure.
 */
export function memberForSpeaker(roster: MemberRosterEntry[], speaker: unknown): string | null {
  if (typeof speaker !== 'string' || isGenericSpeaker(speaker)) return null;
  const sp = speakerClean(speaker);
  const byEmail = roster.find(m => m.email && speakerClean(m.email) === sp);
  if (byEmail) return byEmail.userId;
  const named = roster.filter(m => m.name && speakerClean(m.name));
  const full = named.filter(m => speakerClean(m.name) === sp);
  if (full.length === 1) return full[0].userId;
  if (full.length > 1) return null;
  const first = sp.split(' ')[0];
  if (first.length < 3) return null;
  // "Theo" or "Theo B." for Theo Bramwell: the first name, and any initial that follows agrees.
  const rest = sp.split(' ').slice(1).join(' ');
  const hits = named.filter(m => {
    const parts = speakerClean(m.name).split(' ');
    if (parts[0] !== first) return false;
    return !rest || (parts.slice(1).join(' ').startsWith(rest.replace(/\.$/, '')));
  });
  return hits.length === 1 ? hits[0].userId : null;
}
