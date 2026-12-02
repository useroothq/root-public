// The Accounts table's per-account overview (GET-894, GET-910, GET-924): each account's deal count
// and its latest signal, read in one call (the account_overview RPC,
// supabase/migrations/2026_10_15_account_overview.sql) for the accounts on screen. A latest signal
// the team may not read (its fact came from a private message) is left out. A personal account
// (GET-1016) — marked personal, or one whose people are all marked personal — is someone we know,
// not a deal: it says so (`is_personal`) and has no latest signal.

async function rows(q) { const { data, error } = await q; if (error) throw error; return data ?? []; }

// A database that predates account_overview has the same read under another name: a deployment can
// register it here, and it is used only while account_overview is missing (PostgREST PGRST202).
let fallbackRpc = null;
/** Name an older RPC with account_overview's signature to call while the database lacks it. */
export function registerAccountOverviewFallback(name) { fallbackRpc = name || null; }

async function overviewRows(sb, ws, ids) {
  const args = { p_workspace_id: ws, p_ids: ids };
  const { data, error } = await sb.rpc('account_overview', args);
  if (!error) return data ?? [];
  if (error.code === 'PGRST202' && fallbackRpc) return rows(sb.rpc(fallbackRpc, args));
  throw error;
}

/** The Network accounts (GET-1016, GET-1017): marked personal, or every one of their people is.
 *  `ids` narrows it to those accounts; null asks for the whole workspace (the Accounts list leaves
 *  them out). Starts from the workspace's marks, which are few, so no long id list goes in a URL. */
export async function personalAccountIds(sb, ws, ids = null) {
  const marked = [...new Set((await rows(sb.from('claims').select('entity_id,value').eq('workspace_id', ws).eq('property', 'is_personal').is('invalid_at', null)))
    .filter(c => c.value === true).map(c => c.entity_id))];
  if (!marked.length) return new Set();
  const asked = ids ? new Set(ids) : null;
  const out = new Set();
  const markedAt = new Map();
  for (let i = 0; i < marked.length; i += 100) {
    for (const r of await rows(sb.from('entity_list_rows').select('entity_id,kind,company_id').eq('workspace_id', ws).in('entity_id', marked.slice(i, i + 100)))) {
      if (r.kind === 'account' && (!asked || asked.has(r.entity_id))) out.add(r.entity_id);
      // Marked people per account, against how many people the account has (people_count).
      if (r.kind === 'person' && r.company_id && (!asked || asked.has(r.company_id))) markedAt.set(r.company_id, (markedAt.get(r.company_id) ?? 0) + 1);
    }
  }
  const counted = [...markedAt.keys()].filter(id => !out.has(id));
  for (let i = 0; i < counted.length; i += 100) {
    for (const a of await rows(sb.from('entity_list_rows').select('entity_id,people_count').eq('workspace_id', ws).eq('kind', 'account').in('entity_id', counted.slice(i, i + 100)))) {
      if (a.people_count > 0 && markedAt.get(a.entity_id) >= a.people_count) out.add(a.entity_id);
    }
  }
  return out;
}

/**
 * The accounts whose current relationship is no sale (GET-1174): the group on the newest call with
 * one of their people (or set on one of them by hand) is Network, an investor, a partner. Their
 * deal signals came from a call read before we knew, or from a peer telling us what they spend; the
 * list shows none. A later call that reads them as a buyer brings the signal back. Pure.
 * `peopleOf` Map accountId -> [contactId]; `verdicts` call_relationships rows, newest first;
 * `setRels` Map contactId -> { group, set_at }; `selling(key)` true for a group we sell to.
 */
export function notSelling(peopleOf, verdicts, setRels, selling) {
  const out = new Set();
  for (const [account, people] of peopleOf) {
    const ids = new Set(people.map(String));
    const set = people.map(id => setRels.get(String(id))).filter(Boolean).sort((a, b) => String(b.set_at ?? '').localeCompare(String(a.set_at ?? '')))[0];
    let group = set?.group ?? null;
    for (const r of group ? [] : verdicts) {
      const at = (r.contact_ids ?? []).findIndex(c => ids.has(String(c)));
      if (at >= 0) { group = (Array.isArray(r.people) ? r.people[at] : null) ?? r.group_key; break; }
    }
    if (group && !selling(group)) out.add(account);
  }
  return out;
}

/** An open deal outranks the newest call: a customer's friendly catch-up read as Network keeps its signals. Pure. */
export const hasOpenDeal = (a) => (Number(a?.deal_count) || 0) - (Number(a?.won_deals) || 0) - (Number(a?.lost_deals) || 0) > 0;

async function notSellingAccountIds(sb, ws, ids) {
  // Loaded here, not at the top: this module is also imported straight from src (tests).
  const { loadExtractionGroups, loadSetRelationships, sellsTo, mergeGroups } = await import('../extraction/relationshipGroups.mjs');
  const people = await rows(sb.from('contacts').select('id,company_id').eq('workspace_id', ws).in('company_id', ids).limit(5000));
  if (!people.length) return new Set();
  const peopleOf = new Map();
  for (const p of people) peopleOf.set(p.company_id, [...(peopleOf.get(p.company_id) ?? []), p.id]);
  const contactIds = people.map(p => p.id);
  const verdicts = [];
  for (let i = 0; i < contactIds.length; i += 100) {
    const { data, error } = await sb.from('call_relationships').select('group_key,people,contact_ids,occurred_at')
      .eq('workspace_id', ws).overlaps('contact_ids', contactIds.slice(i, i + 100)).order('occurred_at', { ascending: false, nullsFirst: false }).limit(2000);
    if (error) return new Set();
    verdicts.push(...(data ?? []));
  }
  verdicts.sort((a, b) => String(b.occurred_at ?? '').localeCompare(String(a.occurred_at ?? '')));
  const [groups, setRels] = await Promise.all([loadExtractionGroups(sb, ws).catch(() => mergeGroups([])), loadSetRelationships(sb, ws, contactIds)]);
  const byKey = new Map(groups.map(g => [g.key, g]));
  // A group we no longer know (archived) leaves the account as it was.
  return notSelling(peopleOf, verdicts, setRels, (k) => !byKey.has(k) || byKey.get(k).team || sellsTo(byKey.get(k)));
}

/** [{ id, deal_count, latest_signal, is_personal }] for these account ids, in the RPC's order. */
export async function accountOverview(sb, ws, ids) {
  if (!ids.length) return [];
  const [raw, personal, offSale] = await Promise.all([overviewRows(sb, ws, ids), personalAccountIds(sb, ws, ids),
    notSellingAccountIds(sb, ws, ids).catch(() => new Set())]);
  const accounts = raw.map(a => personal.has(a.id) ? { ...a, is_personal: true, latest_signal: null }
    : offSale.has(a.id) && !hasOpenDeal(a) ? { ...a, is_personal: false, latest_signal: null } : { ...a, is_personal: false });
  const signals = accounts.map(a => a.latest_signal).filter(Boolean);
  if (!signals.length) return accounts;
  // Loaded here, not at the top: this module is also imported straight from src (tests), where the
  // privacy module's TypeScript imports do not resolve.
  const { filterDerivedForViewer, TEAM_VIEWER } = await import('../privacy/messagePrivacy.mjs');
  const facts = await rows(sb.from('claims').select('entity_id,property,value,supporting_observation_ids,derived_visibility').eq('workspace_id', ws).in('entity_id', [...new Set(signals.map(s => s.entity_id).filter(Boolean))]).in('property', [...new Set(signals.map(s => s.claim_property).filter(Boolean))]).is('invalid_at', null));
  const readable = new Set((await filterDerivedForViewer(sb, ws, facts, TEAM_VIEWER, { isDerived: () => true })).map(f => `${f.entity_id}|${f.property}`));
  return accounts.map(a => ({ ...a, latest_signal: a.latest_signal && readable.has(`${a.latest_signal.entity_id}|${a.latest_signal.claim_property}`) ? a.latest_signal : null }));
}

/** Throws 401/403 unless `uid` is a member of `ws`. */
export async function requireWorkspaceMember(sb, ws, uid) {
  const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
  if (!ws || !uid) fail(401, 'Sign in to continue.');
  const { data, error } = await sb.from('workspace_members').select('user_id').eq('workspace_id', ws).eq('user_id', uid).maybeSingle();
  if (error) throw error;
  if (!data) fail(403, 'You are not a member of this workspace.');
}
