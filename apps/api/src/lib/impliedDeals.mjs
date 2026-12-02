// Every Company Brain account is on the deals board (2026-11-05). An account the CRM has deals for
// shows those deals, as many as it has. An account with none shows its implied deal: the account
// itself as "<Account> deal", at the account's own stage, worth what someone said it is worth. It is
// the same deal its account page already opens (id 'account', GET-262); here it carries
// `implied: true` and the id `implied:<account id>` so it is unique on the board.
//
// Nothing is created. Deals are born in the CRM (CLAUDE.md): the implied deal is read off the
// account, never stored, and it leaves the board by itself the day the CRM has a deal for it.

import { getWorkspaceStages, TERMINAL_STAGES, accountStage } from '@useroothq/core';
import { isFocusCountry, domainsForAccounts, facesForAccounts, dealValueByCompany, personStagesForAccounts } from './listRows.mjs';
import { impliedDealName } from './accountDeals.mjs';

const PAGE = 1000;
const BATCH = 200;
const humanize = (s) => String(s ?? '').replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** The outcome an account's stage stands for. Pure. */
export function impliedStatus(stage) {
  if (stage === 'closed_won') return 'won';
  return TERMINAL_STAGES.includes(stage) ? 'lost' : 'open';
}

/**
 * The implied deals of the accounts that have no deal, in the board's row shape. Pure.
 * `stageLabel` names a canonical stage the way the workspace's ladder does.
 */
export function impliedRows(accounts, withDeals, { stageLabel = humanize, values = new Map(), domains = new Map(), faces = new Map() } = {}) {
  return accounts.filter((a) => !withDeals.has(a.entity_id)).map((a) => {
    const stage = a.stage || 'identified';
    const name = a.name || domains.get(a.entity_id) || a.domain || null;
    const people = faces.get(a.entity_id) ?? [];
    return {
      id: `implied:${a.entity_id}`, implied: true,
      name: impliedDealName(name), company_id: a.entity_id, company_name: name,
      company_domain: domains.get(a.entity_id) ?? a.domain ?? null,
      stage: stageLabel(stage), stage_key: stage, status: impliedStatus(stage), value: values.get(a.entity_id) ?? null,
      close_date: null, owner_name: a.owner_name ?? null, last_activity_at: a.last_activity_at ?? null,
      pipeline_id: null, pipeline: null,
      roster_ids: people.map((p) => p.id), roster_people: people, roster_count: people.length, roster_known: false,
      health_score: null, health_reason: null, health_at: null,
    };
  });
}

/** The Company Brain accounts with no deal, as implied deals. Filters like the board's own. */
export async function listImpliedDeals(supabase, workspaceId, { status = 'all', country = null, focusCountry = null, owner = null } = {}) {
  const accounts = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from('company_list_rows')
      .select('entity_id, name, domain, country, stage, owner_name, last_activity_at')
      .eq('workspace_id', workspaceId).eq('kind', 'account')
      .order('entity_id', { ascending: true }).range(from, from + PAGE - 1);
    if (error) throw error;
    accounts.push(...(data ?? []));
    if (!data || data.length < PAGE || accounts.length >= 20000) break;
  }
  const shown = accounts.filter((a) => {
    if (country && !(isFocusCountry(country, focusCountry) ? (a.country === country || !a.country) : a.country === country)) return false;
    if (owner && !(owner.names ?? []).some((n) => n && a.owner_name && n.toLowerCase() === a.owner_name.toLowerCase())) return false;
    return true;
  });
  if (!shown.length) return [];
  // Any deal at all, the CRM's or a closed one, means the account is not implied.
  const ids = shown.map((a) => a.entity_id);
  const withDeals = new Set();
  for (let i = 0; i < ids.length; i += BATCH) {
    const { data, error } = await supabase.from('entity_list_rows').select('company_id')
      .eq('workspace_id', workspaceId).eq('kind', 'deal').in('company_id', ids.slice(i, i + BATCH));
    if (error) throw error;
    for (const r of data ?? []) if (r.company_id) withDeals.add(r.company_id);
  }
  const bare = shown.filter((a) => !withDeals.has(a.entity_id));
  if (!bare.length) return [];
  const bareIds = bare.map((a) => a.entity_id);
  const [ladder, personStages, values, domains, faces] = await Promise.all([
    getWorkspaceStages(supabase, workspaceId).catch(() => []),
    personStagesForAccounts(supabase, workspaceId, bareIds).catch(() => new Map()),
    dealValueByCompany(supabase, bareIds),
    domainsForAccounts(supabase, workspaceId, bareIds),
    facesForAccounts(supabase, workspaceId, bareIds),
  ]);
  // The account's stage by the one rule its deal page reads (GET-263): from its people's stages.
  for (const a of bare) a.stage = accountStage(personStages.get(a.entity_id) ?? []) || a.stage || null;
  const byCanonical = new Map();
  for (const s of ladder ?? []) if (s.canonical && s.label && !byCanonical.has(s.canonical)) byCanonical.set(s.canonical, s.label);
  const rows = impliedRows(bare, new Set(), { stageLabel: (st) => byCanonical.get(st) ?? humanize(st), values, domains, faces });
  return status && status !== 'all' ? rows.filter((r) => r.status === status) : rows;
}
