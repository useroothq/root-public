// Who a mailbox actually talks to (GET-1087), with no model.
//
// A workspace with no CRM and no notetaker has nobody in the graph, and the Gmail sweep only files
// mail against people already there, so the sync would file nothing. A conversation is two-way: we
// wrote to them AND they wrote back. Requiring both is what keeps newsletters, cold pitches and
// everyone we mailed once out of the graph, and it means each person we create lands on People,
// which only shows people who answered. A calendar invite counts as well: someone who invited you,
// or answered yours, knows you, and plenty of real relationships never leave the calendar. Internal and automated addresses go through the same
// filters live mail uses; creating the person and the account is resolveContact's job.

import { isFreeEmailDomain, loadOwnDomains, getInternalIdentities, syncOnlyStore, loadMemberIdentities, teammateAliasMatch, recordMemberAddress, resolveEntity } from '@useroothq/core';
import { isBulkEmail, machineSenderReason, isRoleInbox } from '../utils/emailIdentity.mjs';
import { nameFromEmail } from '../utils/resolveMeeting.mjs';
import { resolveContact } from '../utils/resolveContact.mjs';

// The busiest people first; a mailbox rarely reaches this and the search queries are bounded by it.
export const MAX_DISCOVERED = 2000;

const ADDRESS_RE = /[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}/gi;
const addressesIn = (v) => (Array.isArray(v) ? v.join(',') : String(v ?? '')).match(ADDRESS_RE)?.map(a => a.toLowerCase()) ?? [];

/** An address that can be a person outside the team. Pure. */
export function isExternalPerson(address, { internal = new Set(), ownDomains = new Set(), skipPersonal = false } = {}) {
  const a = String(address ?? '').toLowerCase();
  const domain = a.split('@')[1];
  if (!domain || internal.has(a)) return false;
  // The workspace leaves personal addresses out (GET-1328): no person from a gmail.com or outlook.com.
  if (skipPersonal && isFreeEmailDomain(domain)) return false;
  if (ownDomains.has(domain) && !isFreeEmailDomain(domain)) return false;
  if (machineSenderReason(a) || isBulkEmail(null, a)) return false;
  return !isRoleInbox(a);
}

/** The outside people this mailbox wrote to, busiest first. Pure. */
export function sentCounterparts(messages, scope) {
  const counts = new Map();
  for (const m of messages) {
    for (const a of new Set(addressesIn([m.to, m.recipients, m.cc].flat().filter(Boolean)))) {
      if (isExternalPerson(a, scope)) counts.set(a, (counts.get(a) ?? 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, MAX_DISCOVERED).map(([a]) => a);
}

/** The names this mailbox signs with: a second address under one of them is the same person. Pure. */
export function ownNames(sent) {
  return new Set(sent.map(m => displayName(m.sender ?? m.from ?? '')?.toLowerCase()).filter(Boolean));
}

/** The people, leaving out anyone under the mailbox owner's own name. Pure. */
export function notOurselves(people, names) {
  return new Map([...people].filter(([, name]) => !names.has(String(name ?? '').toLowerCase())));
}

/** The Gmail search for calendar invites and the answers to them. */
export const inviteQuery = (days) => `newer_than:${days}d (filename:invite.ics OR subject:"Invitation:" OR subject:"Updated invitation:" OR subject:"Accepted:")`;

/** Who invited this mailbox, or answered its invite: address → name. Our own sends and marketing are not it. Pure. */
export function inviters(messages, scope) {
  const out = new Map();
  for (const m of messages) {
    const labels = [].concat(m.labelIds ?? m.label_ids ?? []).map(String);
    if (labels.includes('SENT') || labels.includes('CATEGORY_PROMOTIONS')) continue;
    const sender = m.sender ?? m.from ?? '';
    const [from] = addressesIn(sender);
    if (!from || !isExternalPerson(from, scope)) continue;
    const name = displayName(sender);
    if (!out.has(from) || (name && !out.get(from))) out.set(from, name);
  }
  return out;
}

/** "Mara Velde <mara@x.example>" → "Mara Velde". Pure. */
export function displayName(header) {
  const m = /^\s*"?([^"<]+?)"?\s*<[^>]+>/.exec(String(header ?? ''));
  const name = m?.[1]?.trim();
  if (!name || name.includes('@')) return null;
  // Outlook's "Glinder, Gudrun" is last name first.
  const [last, first, ...more] = name.split(/\s*,\s*/);
  return first && !more.length ? `${first} ${last}` : name;
}

/** Of the people we wrote to, who wrote back, and under what name. Pure. Map<address, name|null>. */
export function repliedAmong(messages, candidates) {
  const wanted = new Set(candidates);
  const out = new Map();
  for (const m of messages) {
    const labels = [].concat(m.labelIds ?? m.label_ids ?? []).map(String);
    if (labels.includes('SENT') || labels.includes('CATEGORY_PROMOTIONS')) continue;
    const sender = m.sender ?? m.from ?? '';
    const [from] = addressesIn(sender);
    if (!from || !wanted.has(from)) continue;
    const name = displayName(sender);
    if (!out.has(from) || (name && !out.get(from))) out.set(from, name);
  }
  return out;
}

/**
 * Whether this inbox leaves personal addresses out. Each person chooses for their own inbox
 * (GET-1337); someone who never chose follows the workspace's setting (GET-1328). Before the
 * migrations: no.
 */
export async function skipsPersonal(supabase, workspaceId, ownerUserId = null) {
  if (ownerUserId) {
    const { data, error } = await supabase.from('workspace_members').select('personal_addresses')
      .eq('workspace_id', workspaceId).eq('user_id', ownerUserId).maybeSingle();
    if (!error && data?.personal_addresses) return data.personal_addresses === 'skip';
  }
  const { data, error } = await supabase.from('workspaces').select('personal_addresses').eq('id', workspaceId).maybeSingle();
  return !error && data?.personal_addresses === 'skip';
}

/** The team's addresses and domains, for the filters above. */
export async function internalScope(supabase, workspaceId, mailbox, ownerUserId = null) {
  const internal = new Set(mailbox ? [String(mailbox).toLowerCase()] : []);
  for (const idy of await getInternalIdentities(supabase, workspaceId).catch(() => [])) {
    if (idy.kind === 'email' && idy.value) internal.add(String(idy.value).trim().toLowerCase());
  }
  const ownDomains = await loadOwnDomains(supabase, workspaceId).catch(() => new Set());
  const own = String(mailbox ?? '').split('@')[1]?.toLowerCase();
  if (own && !isFreeEmailDomain(own)) ownDomains.add(own);
  return { internal, ownDomains, skipPersonal: await skipsPersonal(supabase, workspaceId, ownerUserId) };
}

/**
 * Create the people in a conversation and put them on the run's store, so this run's filing can
 * see them before they have the inbound email that makes them show on the contacts view.
 * Returns how many were created. resolveContact creates the account from the domain and matches
 * an existing person first, so a re-run creates nobody twice.
 */
export async function createConversationPeople(supabase, workspaceId, people, deps = {}) {
  const store = syncOnlyStore();
  const members = await Promise.resolve().then(() => (deps.loadMembers ?? loadMemberIdentities)(supabase, workspaceId)).catch(() => []);
  const keepAddress = deps.recordAddress ?? recordMemberAddress;
  const known = deps.resolve ?? ((sb, ws, email) => resolveEntity(sb, ws, { kind: 'email', value: email }));
  let created = 0;
  for (const [email, name] of people) {
    const nm = name || nameFromEmail(email) || '';
    const [first_name, ...rest] = nm.split(/\s+/).filter(Boolean);
    if (!first_name || first_name.length < 2) continue;   // never an email-only record
    // A teammate's own personal address (GET-1228): the same full name on gmail, gmx and the like is
    // them, not a contact. The address joins theirs, so the filing that follows reads it as the team.
    // A record that exists already is left to the clean-up, which respects "Not a teammate".
    const alias = teammateAliasMatch({ name: nm, email }, members);
    if (alias && !(await Promise.resolve().then(() => known(supabase, workspaceId, email)).catch(() => null))) {
      try { await keepAddress(supabase, workspaceId, { userId: alias.userId, email, source: 'name_match' }); continue; }
      catch (e) { console.warn('[MAIL_DISCOVERY] teammate address not kept:', e?.message || e); }
    }
    try {
      const r = await resolveContact(supabase, workspaceId,
        { email, first_name, last_name: rest.join(' ') || null, source: 'gmail' }, { createIfMissing: true });
      if (r?.contact?.id) store?.discovered.set(email, { id: r.contact.id, company_id: r.contact.company_id ?? null });
      if (r?.created) created++;
    } catch (e) { console.warn('[MAIL_DISCOVERY] create failed:', e?.message || e); }
  }
  return created;
}
