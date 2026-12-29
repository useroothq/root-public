// The reads behind a deal's own activity and its plan (GET-1852). The rules are pure, in
// services/dealPlan.mjs; this file only gathers what they need, in chunks of 100 ids, and filters
// in code as well as in the query so a partial PostgREST fake reads the same.

import { dealActivity, dealPlan, planCandidates } from '../services/dealPlan.mjs';
import { stepFromClaim } from '../services/nextStepSignals.mjs';

const CHUNK = 100;
const ms = (v) => { const t = v ? Date.parse(String(v)) : NaN; return Number.isFinite(t) ? t : NaN; };

async function chunked(ids, read) {
  const out = [];
  const list = [...new Set(ids.filter(Boolean))];
  for (let i = 0; i < list.length; i += CHUNK) {
    const { data, error } = await read(list.slice(i, i + CHUNK));
    if (error) {
      if (error.code === '42P01' || error.code === 'PGRST205') return out;   // table not there yet
      throw new Error(error.message);
    }
    out.push(...(data ?? []));
  }
  return out;
}

/**
 * Who is on each deal and who else is at its account, for the open CRM deals among `deals`
 * (`{ id, company_id, status, implied }`). Returns Map dealId → { stakeholders: [{ id, at }],
 * accountPeople: [{ id, at }], otherDealPeople: [id], accountAt }.
 */
export async function loadDealScopes(supabase, workspaceId, deals) {
  const open = deals.filter((d) => d.status === 'open' && !d.implied && d.id && d.company_id);
  const scopes = new Map();
  if (!open.length) return scopes;
  const edges = await chunked(open.map((d) => d.id), (ids) => supabase.from('relationships')
    .select('from_entity_id, to_entity_id').eq('workspace_id', workspaceId).eq('type', 'stakeholder_of')
    .in('to_entity_id', ids).is('valid_to', null));
  const peopleOf = new Map();
  for (const e of edges) {
    if (!peopleOf.has(e.to_entity_id)) peopleOf.set(e.to_entity_id, new Set());
    peopleOf.get(e.to_entity_id).add(e.from_entity_id);
  }
  const openByAccount = new Map();
  for (const d of open) openByAccount.set(d.company_id, [...(openByAccount.get(d.company_id) ?? []), d.id]);
  const shared = [...openByAccount].filter(([, ids]) => ids.length > 1).map(([acc]) => acc);

  const [accountRows, sharedPeople, stakeholderRows] = await Promise.all([
    chunked([...openByAccount.keys()], (ids) => supabase.from('entity_list_rows').select('entity_id, last_activity_at')
      .eq('workspace_id', workspaceId).eq('kind', 'account').in('entity_id', ids)),
    chunked(shared, (ids) => supabase.from('entity_list_rows').select('entity_id, company_id, last_activity_at')
      .eq('workspace_id', workspaceId).eq('kind', 'person').in('company_id', ids)),
    chunked([...new Set(edges.map((e) => e.from_entity_id))], (ids) => supabase.from('entity_list_rows').select('entity_id, last_activity_at')
      .eq('workspace_id', workspaceId).eq('kind', 'person').in('entity_id', ids)),
  ]);
  // At an account with several open deals, what was filed on the account itself (no person on it, such
  // as a rep's note on the company) counts for each of them (GET-1852).
  const ownRows = await chunked(shared, (ids) => supabase.from('observations').select('entity_id, observed_at, property')
    .eq('workspace_id', workspaceId).eq('kind', 'event').like('property', 'interaction.%').in('entity_id', ids)
    .order('observed_at', { ascending: false }).limit(ids.length * 200)).catch(() => []);
  const accountOwnAt = new Map();
  for (const r of ownRows) {
    if (!String(r.property ?? '').startsWith('interaction.')) continue;
    if (!(ms(r.observed_at) <= ms(accountOwnAt.get(r.entity_id)))) accountOwnAt.set(r.entity_id, r.observed_at);
  }
  const accountAt = new Map(accountRows.map((r) => [r.entity_id, r.last_activity_at ?? null]));
  const personAt = new Map([...stakeholderRows, ...sharedPeople].map((r) => [r.entity_id, r.last_activity_at ?? null]));
  const peopleAt = new Map();
  for (const r of sharedPeople) peopleAt.set(r.company_id, [...(peopleAt.get(r.company_id) ?? []), { id: r.entity_id, at: r.last_activity_at ?? null }]);

  for (const d of open) {
    const mine = [...(peopleOf.get(d.id) ?? [])];
    const siblings = (openByAccount.get(d.company_id) ?? []).filter((id) => id !== d.id);
    const otherDealPeople = [...new Set(siblings.flatMap((id) => [...(peopleOf.get(id) ?? [])]))].filter((p) => !mine.includes(p));
    scopes.set(d.id, {
      stakeholders: mine.map((id) => ({ id, at: personAt.get(id) ?? null })),
      accountPeople: peopleAt.get(d.company_id) ?? [],
      // Two open deals with no one on either: neither can claim a person, so the account's activity
      // is shared as before.
      otherDealPeople,
      shared: siblings.length > 0,
      accountAt: accountAt.get(d.company_id) ?? null,
      accountOwnAt: accountOwnAt.get(d.company_id) ?? null,
    });
  }
  return scopes;
}

/** A deal's last activity from its scope: see dealActivity. */
export function scopedDealActivity(deal, scope) {
  if (!scope) return { at: deal.last_activity_at ?? null, basis: deal.last_activity_at ? 'deal' : null };
  return dealActivity({
    own: deal.last_activity_at ?? null,
    stakeholders: scope.stakeholders,
    accountAt: scope.accountAt,
    accountPeople: scope.accountPeople,
    otherDealPeople: scope.otherDealPeople,
    accountOwnAt: scope.accountOwnAt ?? null,
  });
}

const MEETING_PROPS = ['interaction.meeting_scheduled', 'interaction.meeting_booked', 'interaction.meeting_held'];
const PLAN_PROPS = [...MEETING_PROPS, 'interaction.note_added'];
const MEETING = /^interaction\.meeting_(scheduled|booked|held)$/;
const NOTE = /^interaction\.note_added$/;

/**
 * The plan for each open CRM deal (see dealPlan): Map dealId → plan or null. Reads what is filed on
 * the deal (observation_deals: booked meetings and rep notes), and the booked meetings, notes and
 * agreed next steps of the people who are the deal's (its stakeholders; at an account with one open
 * deal, everyone at it and the account itself; with several, the people on no other open deal).
 */
export async function loadDealPlans(supabase, workspaceId, deals, scopes, { now = Date.now() } = {}) {
  const open = deals.filter((d) => d.status === 'open' && !d.implied && d.id);
  const plans = new Map();
  if (!open.length) return plans;

  // Whose things count for each deal.
  const entitiesOf = new Map();
  for (const d of open) {
    const s = scopes?.get(d.id);
    const ids = new Set((s?.stakeholders ?? []).map((p) => p.id));
    if (s && !s.shared && d.company_id) ids.add(d.company_id);
    if (s?.shared) {
      const others = new Set(s.otherDealPeople);
      for (const p of s.accountPeople) if (!others.has(p.id)) ids.add(p.id);
    }
    entitiesOf.set(d.id, ids);
  }
  // At a single-deal account, everyone who works there.
  const singleAccounts = open.filter((d) => scopes?.get(d.id) && !scopes.get(d.id).shared && d.company_id).map((d) => d.company_id);
  const staff = await chunked(singleAccounts, (ids) => supabase.from('entity_list_rows').select('entity_id, company_id')
    .eq('workspace_id', workspaceId).eq('kind', 'person').in('company_id', ids));
  const staffOf = new Map();
  for (const r of staff) staffOf.set(r.company_id, [...(staffOf.get(r.company_id) ?? []), r.entity_id]);
  for (const d of open) {
    const s = scopes?.get(d.id);
    if (s && !s.shared) for (const p of staffOf.get(d.company_id) ?? []) entitiesOf.get(d.id).add(p);
  }

  const links = await chunked(open.map((d) => d.id), (ids) => supabase.from('observation_deals')
    .select('observation_id, deal_entity_id').eq('workspace_id', workspaceId).in('deal_entity_id', ids));
  const linkedTo = new Map();
  for (const l of links) linkedTo.set(l.observation_id, [...(linkedTo.get(l.observation_id) ?? []), l.deal_entity_id]);

  const cols = 'id, entity_id, property, observed_at, value, source_ref';
  const wanted = (o) => (MEETING.test(o.property) && ms(o.observed_at) > now) || NOTE.test(o.property);
  const allEntities = [...new Set([...entitiesOf.values()].flatMap((s) => [...s]))];
  const [linkedObs, entityObs, claims] = await Promise.all([
    chunked([...linkedTo.keys()], (ids) => supabase.from('observations').select(cols)
      .eq('workspace_id', workspaceId).in('id', ids).in('property', PLAN_PROPS)),
    chunked(allEntities, (ids) => supabase.from('observations').select(cols)
      .eq('workspace_id', workspaceId).in('entity_id', ids).in('property', PLAN_PROPS)
      .gte('observed_at', new Date(now - 400 * 86_400_000).toISOString())
      .order('observed_at', { ascending: false }).limit(5000)),
    chunked(allEntities, (ids) => supabase.from('claims')
      .select('entity_id, property, value, valid_from, last_observed_at')
      .eq('workspace_id', workspaceId).in('entity_id', ids).like('property', 'action_item.%')),
  ]);

  const inputs = new Map(open.map((d) => [d.id, { meetings: [], notes: [], steps: [] }]));
  const seen = new Map(open.map((d) => [d.id, new Set()]));
  const file = (dealId, o) => {
    const box = inputs.get(dealId);
    if (!box || !wanted(o) || seen.get(dealId).has(o.id)) return;
    seen.get(dealId).add(o.id);
    if (MEETING.test(o.property)) box.meetings.push({ at: o.observed_at, title: o.value?.description ?? null, source_ref: o.source_ref ?? o.id });
    else {
      const text = o.value?.summary ?? o.value?.text ?? null;
      if (text) box.notes.push({ text, at: o.observed_at, source_ref: o.source_ref ?? o.id });
    }
  };
  const dealsOf = new Map();
  for (const [dealId, ids] of entitiesOf) for (const id of ids) dealsOf.set(id, [...(dealsOf.get(id) ?? []), dealId]);
  for (const o of linkedObs) for (const dealId of linkedTo.get(o.id) ?? []) file(dealId, o);
  for (const o of entityObs) for (const dealId of dealsOf.get(o.entity_id) ?? []) file(dealId, o);
  for (const c of claims) {
    if (!String(c.property ?? '').startsWith('action_item.')) continue;
    const step = stepFromClaim(c);
    if (!step) continue;
    for (const dealId of dealsOf.get(c.entity_id) ?? []) inputs.get(dealId).steps.push({
      title: step.title, due_at: step.due_at, status: step.status, source_ref: step.source_ref, quote: step.quote, agreed_at: step.agreed_at,
    });
  }
  for (const d of open) plans.set(d.id, dealPlan(planCandidates(inputs.get(d.id)), now));
  return plans;
}
