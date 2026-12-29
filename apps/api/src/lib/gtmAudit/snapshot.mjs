// The audit's snapshot from Root's own warehouse (GET-1670).
//
// The deals, their stage history and the companies come from the read-only warehouse views (the same
// ones the `sql` tool reads, held to the same scope). When each open deal was last touched comes from
// the conversations Root read: a deal's activity is its own, its company's, the company's people's
// (works_at) and its roster's (stakeholder_of), the same rule the revenue report uses, so the two never
// disagree about whether a deal went quiet.
//
// PIPE-08 and PIPE-09 (GET-1747) read two more things for the open deals: the stored close-date history (the
// same `close_date` observations crm_coverage reads, the CRM's property history plus each sync's current
// value) and the dated timings buyers stated on calls and in email (timeline facts that carry their own
// date, occurred_start, GET-1051).
//
// buildSnapshot is pure; loadWarehouseSnapshot only reads.

import { runReadonlySql, SQL_MAX_LIMIT, getTierThresholds, loadDealCloseDateObservations } from '@useroothq/core';
import { pageAll } from '../pageAll.mjs';
import { isTouch } from '../activityKinds.mjs';

const DAY = 86_400_000;
const TOUCH_LOOKBACK_DAYS = 400;

const DEALS_SQL = `select entity_id, crm_id, name, amount, currency, pipeline_id, stage, stage_label, close_date, opened_at,
  owner_id, account_entity_id, lost_reason, archived from deals where archived is not true`;
export const HISTORY_SQL = `select deal_entity_id, stage, stage_label, changed_at from deal_stage_history order by changed_at desc`;
const ACCOUNTS_SQL = `select entity_id, name, domain, owner_id, archived from accounts where archived is not true`;

/** Rows from run_readonly_sql as objects. */
export function rowsToObjects(run) {
  if (!run?.ok) return [];
  return run.rows.map((r) => Object.fromEntries(run.columns.map((c, i) => [c, r[i]])));
}

/**
 * The snapshot the rules read. Pure.
 * observations: [{ entity_id, property, source, observed_at, created_at }]
 * worksAt: [{ from_entity_id (person), to_entity_id (company) }]
 * stakeholders: [{ from_entity_id (person), to_entity_id (deal) }]
 */
/** YYYY-MM-DD and a real calendar day (the shape extraction stores, occurredDates.mjs), else null. */
function strictIsoDate(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v.trim())) return null;
  const d = new Date(`${v.trim()}T12:00:00Z`);
  return Number.isFinite(d.getTime()) && d.toISOString().slice(0, 10) === v.trim() ? v.trim() : null;
}

const val = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);

/**
 * The dated timings buyers stated, each on the open deal it is about (GET-1747). A timeline fact is an event
 * with its own date (value.metadata.occurred_start). Its deal: the one its source conversation was filed on
 * (observation_deals), else the deal it sits on, else, for a fact on a company or on someone who works there,
 * the company's only open deal. A company with several open deals and no filing gives none: never a guess.
 * Pure.
 */
export function buyerTimingRows({ claims = [], openDeals = [], worksAt = [], observationDeals = [] }) {
  const open = new Set(openDeals.map(d => d.entity_id));
  const openByAccount = new Map();
  for (const d of openDeals) {
    if (!d.account_entity_id) continue;
    if (!openByAccount.has(d.account_entity_id)) openByAccount.set(d.account_entity_id, []);
    openByAccount.get(d.account_entity_id).push(d.entity_id);
  }
  const companyOf = new Map(worksAt.map(e => [e.from_entity_id, e.to_entity_id]));
  const filedOn = new Map();
  for (const o of observationDeals) {
    if (!filedOn.has(o.observation_id)) filedOn.set(o.observation_id, new Set());
    filedOn.get(o.observation_id).add(o.deal_entity_id);
  }
  const out = [];
  for (const c of claims) {
    const v = c.value ?? {}; const m = v.metadata ?? {};
    if (String(v.category ?? '').toLowerCase() !== 'timeline' || m.fact_kind === 'state') continue;
    const starts = strictIsoDate(m.occurred_start);
    if (!starts) continue;
    const ends = strictIsoDate(m.occurred_end) ?? starts;
    // Filed on a deal: that deal, and only while it is open. A conversation filed on a closed deal is about that
    // deal, never handed to another one at the company.
    const filed = [...new Set((c.supporting_observation_ids ?? []).flatMap(id => [...(filedOn.get(id) ?? [])]))];
    let deals = filed.filter(id => open.has(id));
    if (!filed.length && open.has(c.entity_id)) deals = [c.entity_id];
    if (!filed.length && !deals.length) {
      const only = openByAccount.get(openByAccount.has(c.entity_id) ? c.entity_id : companyOf.get(c.entity_id)) ?? [];
      if (only.length === 1) deals = only;
    }
    for (const id of deals) out.push({ deal_id: id, starts_on: starts, ends_on: ends, said_at: c.valid_from ?? null, claim_id: c.id ?? null, filed: filed.length > 0 });
  }
  return out;
}

export function buildSnapshot({ dealRows = [], historyRows = [], accountRows = [], subscriptionRows = [], observations = [], worksAt = [], stakeholders = [], icpPredictions = [], icpWritten = null, tierThresholds = null, now = Date.now(), source = 'warehouse', caveats = [], closeDateRows = [], timingClaims = null, observationDeals = [] }) {
  // The latest ICP score per company (rows arrive newest first; the first one wins).
  const icpScore = new Map();
  for (const p of icpPredictions) {
    if (icpScore.has(p.entity_id)) continue;
    const sc = Number(p.predicted_value?.score);
    icpScore.set(p.entity_id, Number.isFinite(sc) ? sc : null);
  }
  const lastTouch = new Map();
  for (const o of observations) {
    if (!isTouch(o)) continue;
    const ts = Date.parse(o.observed_at ?? o.created_at ?? '');
    if (!Number.isFinite(ts) || ts > now) continue;
    if (ts > (lastTouch.get(o.entity_id) ?? -Infinity)) lastTouch.set(o.entity_id, ts);
  }
  const peopleAt = new Map();
  for (const e of worksAt) {
    if (!peopleAt.has(e.to_entity_id)) peopleAt.set(e.to_entity_id, []);
    peopleAt.get(e.to_entity_id).push(e.from_entity_id);
  }
  const roster = new Map();
  for (const e of stakeholders) {
    if (!roster.has(e.to_entity_id)) roster.set(e.to_entity_id, []);
    roster.get(e.to_entity_id).push(e.from_entity_id);
  }
  const touchFor = (dealId, accountId) => {
    const ids = [dealId, accountId, ...(accountId ? peopleAt.get(accountId) ?? [] : []), ...(roster.get(dealId) ?? [])].filter(Boolean);
    let best = -Infinity;
    for (const id of ids) best = Math.max(best, lastTouch.get(id) ?? -Infinity);
    return Number.isFinite(best) ? new Date(best).toISOString() : null;
  };

  const deals = dealRows.map((r) => ({
    id: r.entity_id ?? `crm:${r.crm_id}`, crm_id: r.crm_id ?? null, name: r.name ?? null,
    amount: r.amount == null ? null : Number(r.amount), currency: r.currency ?? null,
    pipeline_id: r.pipeline_id ?? null, stage: r.stage ?? null, stage_label: r.stage_label ?? null,
    close_date: r.close_date ?? null, opened_at: r.opened_at ?? null, owner_id: r.owner_id ?? null,
    account_id: r.account_entity_id ?? null, lost_reason: r.lost_reason ?? null, archived: r.archived === true,
    last_touch_at: r.entity_id ? touchFor(r.entity_id, r.account_entity_id) : null,
  }));
  const stage_history = historyRows.filter(h => h.deal_entity_id).map((h) => ({
    deal_id: h.deal_entity_id, stage: h.stage ?? null, stage_label: h.stage_label ?? h.stage ?? null, changed_at: h.changed_at,
  }));
  const accounts = accountRows.map((a) => ({
    id: a.entity_id, name: a.name ?? null, domain: a.domain ?? null, owner_id: a.owner_id ?? null, archived: a.archived === true,
    icp_score: icpScore.get(a.entity_id) ?? null,
  }));
  // Subscriptions on companies from the HubSpot commerce sync (one `subscription.<id>` observation each,
  // its value the subscription's properties as first synced), for ICP-04's retention (GET-1680).
  const subscriptions = subscriptionRows.filter(r => r.entity_id).map((r) => ({
    account_id: r.entity_id, status: String(r.value?.hs_status ?? r.value?.status ?? '').toLowerCase() || null,
  }));
  const icp = { written: icpWritten, ...(tierThresholds ? { thresholds: tierThresholds } : {}) };
  const close_date_history = closeDateRows.filter(r => r.entity_id && r.observed_at).map(r => ({ deal_id: r.entity_id, close_date: val(r.value) ?? null, changed_at: r.observed_at }));
  // Null claims means they could not be read: PIPE-09 then says not assessed rather than nothing found.
  const openDeals = dealRows.filter(r => r.entity_id && r.archived !== true && !['closed_won', 'closed_lost', 'disqualified', 'churned'].includes(r.stage));
  const timing = timingClaims == null ? {} : { buyer_timing: buyerTimingRows({ claims: timingClaims, openDeals, worksAt, observationDeals }) };
  return { as_of: new Date(now).toISOString(), source, deals, stage_history, accounts, subscriptions, icp, caveats, close_date_history, ...timing };
}

/**
 * Is an ICP written down for the team? The GTM Brain's Market "Ideal customer profile" item, or an
 * ICP foundation, with real text in it. Null when neither could be read.
 */
export async function readIcpWritten(supabase, workspaceId) {
  const substantive = (t) => String(t ?? '').replace(/\s+/g, ' ').trim().length >= 80;
  try {
    const [brain, found] = await Promise.all([
      supabase.from('brain_items').select('key, section, body, status').eq('workspace_id', workspaceId).eq('key', 'icp'),
      supabase.from('foundations').select('body_md').eq('workspace_id', workspaceId).eq('kind', 'icp'),
    ]);
    if (brain.error && found.error) return null;
    const inBrain = (brain.data ?? []).some(r => r.status !== 'archived' && substantive(r.body));
    const inFoundations = (found.data ?? []).some(r => substantive(r.body_md));
    return inBrain || inFoundations;
  } catch {
    return null;
  }
}

/** Read the snapshot for one workspace. `scope` is the caller's SQL scope (routes/v2/sql.mjs sqlScopeFor). */
export async function loadWarehouseSnapshot(supabase, workspaceId, { scope = {}, now = Date.now() } = {}) {
  const sql = (query) => runReadonlySql(supabase, { workspaceId, query, limit: SQL_MAX_LIMIT, scope });
  const since = new Date(now - TOUCH_LOOKBACK_DAYS * DAY).toISOString();
  const [dealsRun, historyRun, accountsRun, observations, worksAt, stakeholders, icpPredictions, tierThresholds, icpWritten, subscriptionRows] = await Promise.all([
    sql(DEALS_SQL), sql(HISTORY_SQL), sql(ACCOUNTS_SQL),
    pageAll(() => supabase.from('observations')
      .select('id, entity_id, property, source, observed_at, created_at')
      .eq('workspace_id', workspaceId).like('property', 'interaction.%').gte('observed_at', since)
      .order('observed_at', { ascending: false }).order('id', { ascending: false })),
    pageAll(() => supabase.from('relationships').select('from_entity_id, to_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'works_at').is('valid_to', null).order('id', { ascending: true })),
    pageAll(() => supabase.from('relationships').select('from_entity_id, to_entity_id')
      .eq('workspace_id', workspaceId).eq('type', 'stakeholder_of').is('valid_to', null).order('id', { ascending: true })),
    pageAll(() => supabase.from('predictions').select('entity_id, predicted_value, predicted_at')
      .eq('workspace_id', workspaceId).eq('kind', 'icp_fit')
      .order('predicted_at', { ascending: false }).order('id', { ascending: false })).catch(() => []),
    getTierThresholds(supabase, workspaceId).catch(() => null),
    readIcpWritten(supabase, workspaceId),
    pageAll(() => supabase.from('observations').select('id, entity_id, property, value')
      .eq('workspace_id', workspaceId).like('property', 'subscription.%')
      .order('id', { ascending: true })).catch(() => []),
  ]);

  const caveats = [];
  for (const [name, run] of [['deals', dealsRun], ['stage history', historyRun], ['companies', accountsRun]]) {
    if (!run.ok) caveats.push(`The ${name} could not be read (${run.error}); checks that need them say not assessed.`);
    else if (run.truncated) caveats.push(`Only the first ${SQL_MAX_LIMIT} ${name} rows were read; counts on ${name} are a floor.`);
  }
  if (!dealsRun.ok && dealsRun.error === 'sql_unavailable') {
    caveats.push('The CRM warehouse is not set up for this workspace yet, so there are no deals to audit. Connect HubSpot, or run the audit through your own agent\'s CRM connector.');
  }
  caveats.push(`Last touch is read from the conversations Root holds for the last ${TOUCH_LOOKBACK_DAYS} days: the deal, its company, the company's people and the deal's roster.`);

  const dealRows = rowsToObjects(dealsRun);
  const { closeDateRows, timingClaims, observationDeals } = await loadDealEvidence(supabase, workspaceId, { dealRows, worksAt, caveats });
  return buildSnapshot({
    dealRows, historyRows: rowsToObjects(historyRun), accountRows: rowsToObjects(accountsRun),
    subscriptionRows, observations, worksAt, stakeholders, icpPredictions, icpWritten, tierThresholds, now, source: 'warehouse', caveats,
    closeDateRows, timingClaims, observationDeals,
  });
}

const BATCH = 200;
const batches = (xs) => Array.from({ length: Math.ceil(xs.length / BATCH) }, (_, i) => xs.slice(i * BATCH, (i + 1) * BATCH));

/**
 * For the open deals: their stored close-date history, the timeline facts on them, their companies and the
 * people there, and the deals those facts' conversations were filed on (GET-1747). Read by id in batches,
 * never a workspace scan. A read that fails leaves its check not assessed, with a caveat. The forecast reads the
 * same evidence (syncedForecast.mjs, GET-342).
 */
export async function loadDealEvidence(supabase, workspaceId, { dealRows, worksAt, caveats }) {
  const open = dealRows.filter(r => r.entity_id && !['closed_won', 'closed_lost', 'disqualified', 'churned'].includes(r.stage));
  const dealIds = open.map(r => r.entity_id);
  const accountIds = [...new Set(open.map(r => r.account_entity_id).filter(Boolean))];
  const atAccounts = new Set(accountIds);
  const people = [...new Set(worksAt.filter(e => atAccounts.has(e.to_entity_id)).map(e => e.from_entity_id))];
  let closeDateRows = [];
  try {
    closeDateRows = await loadCloseDateRows(supabase, workspaceId, dealIds);
  } catch {
    caveats.push('The close-date history could not be read, so close dates moved twice is not assessed.');
  }
  let timingClaims = null, observationDeals = [];
  try {
    const ids = [...dealIds, ...accountIds, ...people];
    // Half-open range on property: the note claims, as an index scan (crmCoverage.mjs).
    const claims = await inTurn(ids, b => pageAll(() => supabase.from('claims')
      .select('id, entity_id, value, valid_from, supporting_observation_ids').eq('workspace_id', workspaceId).is('invalid_at', null)
      .like('property', 'note.%').in('entity_id', b)
      .order('id', { ascending: true })));
    timingClaims = claims.filter(c => String(c.value?.category ?? '').toLowerCase() === 'timeline' && c.value?.metadata?.occurred_start);
    const obsIds = [...new Set(timingClaims.flatMap(c => c.supporting_observation_ids ?? []))];
    observationDeals = await inTurn(obsIds, b => pageAll(() => supabase.from('observation_deals')
      .select('observation_id, deal_entity_id').eq('workspace_id', workspaceId).in('observation_id', b)
      .order('observation_id', { ascending: true }).order('deal_entity_id', { ascending: true })));
  } catch {
    timingClaims = null;
    caveats.push('What buyers said about timing could not be read, so buyer timing against the close date is not assessed.');
  }
  return { closeDateRows, timingClaims, observationDeals };
}

/**
 * The close-date history of these deals: every `close_date` observation (the CRM's property history plus
 * each sync's current value), oldest first. Delegated to @useroothq/core (GET-1937).
 */
export async function loadCloseDateRows(supabase, workspaceId, dealIds) {
  return loadDealCloseDateObservations(supabase, workspaceId, dealIds);
}

/** The batches one after another, so a big pipeline never opens dozens of reads at once. */
async function inTurn(xs, read) {
  const out = [];
  for (const b of batches(xs)) out.push(...await read(b));
  return out;
}
