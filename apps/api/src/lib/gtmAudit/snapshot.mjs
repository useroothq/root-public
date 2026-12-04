// The audit's snapshot from Root's own warehouse (GET-1670).
//
// The deals, their stage history and the companies come from the read-only warehouse views (the same
// ones the `sql` tool reads, held to the same scope). When each open deal was last touched comes from
// the conversations Root read: a deal's activity is its own, its company's, the company's people's
// (works_at) and its roster's (stakeholder_of), the same rule the revenue report uses, so the two never
// disagree about whether a deal went quiet.
//
// buildSnapshot is pure; loadWarehouseSnapshot only reads.

import { runReadonlySql, SQL_MAX_LIMIT, getTierThresholds } from '@useroothq/core';
import { pageAll } from '../pageAll.mjs';
import { isTouch } from '../activityKinds.mjs';

const DAY = 86_400_000;
const TOUCH_LOOKBACK_DAYS = 400;

const DEALS_SQL = `select entity_id, crm_id, name, amount, currency, pipeline_id, stage, stage_label, close_date, opened_at,
  owner_id, account_entity_id, lost_reason, archived from deals where archived is not true`;
const HISTORY_SQL = `select deal_entity_id, stage, stage_label, changed_at from deal_stage_history order by changed_at desc`;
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
export function buildSnapshot({ dealRows = [], historyRows = [], accountRows = [], observations = [], worksAt = [], stakeholders = [], icpPredictions = [], icpWritten = null, tierThresholds = null, now = Date.now(), source = 'warehouse', caveats = [] }) {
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
  const icp = { written: icpWritten, ...(tierThresholds ? { thresholds: tierThresholds } : {}) };
  return { as_of: new Date(now).toISOString(), source, deals, stage_history, accounts, icp, caveats };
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
  const [dealsRun, historyRun, accountsRun, observations, worksAt, stakeholders, icpPredictions, tierThresholds, icpWritten] = await Promise.all([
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

  return buildSnapshot({
    dealRows: rowsToObjects(dealsRun), historyRows: rowsToObjects(historyRun), accountRows: rowsToObjects(accountsRun),
    observations, worksAt, stakeholders, icpPredictions, icpWritten, tierThresholds, now, source: 'warehouse', caveats,
  });
}
