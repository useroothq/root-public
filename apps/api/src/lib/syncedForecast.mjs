// The synced CRM's deals, shaped for the forecast (GET-1787).
//
// runForecast forecasts accounts: each row an account placed on the ladder, weighed by a learned P(win) and a
// close-time model. With a CRM synced that read the account's stage instead of the deal's, left P(close) empty
// on most rows, and listed accounts that are not deals, so a real pipeline forecast close to nothing. A CRM
// already says what each deal is worth, where it stands and when it should close, so with deals synced the
// forecast reads them as the CRM holds them, through the same forecastFromSnapshot the agent's snapshot uses:
// the same portal gives the same number either way.
//
// The deals come from the warehouse's `deals` view (the one the `sql` tool and the audit read); the rep's call
// and the stage probability come from the raw HubSpot properties the view carries.

import { runReadonlySql, SQL_MAX_LIMIT } from '@useroothq/core';
import { rowsToObjects, loadDealEvidence, buyerTimingRows, HISTORY_SQL, loadCloseDateRows } from './gtmAudit/snapshot.mjs';
import { pageAll } from './pageAll.mjs';
import { SYNCED_SOURCE } from './agentCrm.mjs';

const DEALS_SQL = `select entity_id, crm_id, name, amount, currency, stage, stage_label, close_date, opened_at, owner_id, account_entity_id, archived,
  properties->>'hs_deal_stage_probability' as stage_probability,
  properties->>'hs_manual_forecast_category' as forecast_category,
  properties->>'hs_next_step' as next_step,
  properties->>'hs_next_step_updated_at' as next_step_at
  from deals where archived is not true`;

const num = (v) => (v == null || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));
const text = (v) => (v == null || String(v).trim() === '' ? null : String(v).trim());

/** The synced deals as a forecast snapshot. Pure. A deal Root has not resolved to an entity is left out. */
export function syncedDealsSnapshot(rows, { now = Date.now() } = {}) {
  const deals = rows.filter((r) => r.entity_id).map((r) => ({
    id: r.entity_id, crm_id: r.crm_id ?? null, name: r.name ?? null,
    amount: num(r.amount), currency: r.currency ?? null,
    stage: r.stage ?? null, stage_label: r.stage_label ?? null,
    close_date: r.close_date ?? null, opened_at: r.opened_at ?? null, owner_id: r.owner_id ?? null,
    account_entity_id: r.account_entity_id ?? null,
    archived: r.archived === true,
    stage_probability: num(r.stage_probability),
    forecast_category: text(r.forecast_category), next_step: text(r.next_step)?.split(/\r?\n/)[0] ?? null, next_step_at: text(r.next_step_at),
  }));
  return { source: SYNCED_SOURCE, as_of: new Date(now).toISOString(), deals };
}

const CLOSED = new Set(['closed_won', 'closed_lost', 'disqualified', 'churned']);
const val = (v) => (v && typeof v === 'object' && 'value' in v ? v.value : v);

/**
 * The evidence on each open deal's timing (GET-342, GET-343), read the way the audit reads it for PIPE-08 and
 * PIPE-09 (gtmAudit/snapshot.mjs loadDealEvidence): the close-date history, the stage history and the dated
 * timings buyers stated. Returned in the snapshot's own shape. A read that fails leaves that part out, with a
 * caveat, so the forecast says unknown rather than none.
 */
export async function loadTimingEvidence(supabase, workspaceId, rows, { sql }) {
  const caveats = [];
  const dealRows = rows.filter((r) => r.entity_id && r.archived !== true);
  const worksAt = await pageAll(() => supabase.from('relationships').select('from_entity_id, to_entity_id')
    .eq('workspace_id', workspaceId).eq('type', 'works_at').is('valid_to', null).order('id', { ascending: true }))
    .catch(() => []);
  const [history, evidence] = await Promise.all([
    sql(HISTORY_SQL).catch(() => null),
    loadDealEvidence(supabase, workspaceId, { dealRows, worksAt, caveats }),
  ]);
  const openDeals = dealRows.filter((r) => !CLOSED.has(r.stage));
  const out = { caveats };
  out.close_date_history = evidence.closeDateRows.filter((r) => r.entity_id && r.observed_at)
    .map((r) => ({ deal_id: r.entity_id, close_date: val(r.value) ?? null, changed_at: r.observed_at }));
  if (history?.ok) {
    out.stage_history = rowsToObjects(history).filter((h) => h.deal_entity_id)
      .map((h) => ({ deal_id: h.deal_entity_id, stage: h.stage ?? null, changed_at: h.changed_at }));
  } else {
    // Without the stage history a slip cannot be told from a slip with progress: leave the close dates out too.
    out.close_date_history = [];
    caveats.push('The stage history could not be read, so close dates slipping without progress is not assessed.');
  }
  if (evidence.timingClaims != null) {
    out.buyer_timing = buyerTimingRows({ claims: evidence.timingClaims, openDeals, worksAt, observationDeals: evidence.observationDeals });
  }
  return out;
}

/**
 * The synced deals, or null when the warehouse holds none (no CRM synced, the warehouse not set up, or a read
 * that failed): the caller then keeps the account forecast.
 */
/**
 * The close-date history of the decided deals in a synced snapshot (GET-1930): the timing evidence only reads
 * open deals, but learning coverage from past quarters needs each decided deal's close date as it stood on a
 * past quarter's first day. Only deals decided in the last 27 months. Null when the read fails.
 */
export async function loadDecidedCloseHistory(supabase, workspaceId, snapshot, { now = Date.now() } = {}) {
  const floor = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth() - 27, 1);
  const ids = (snapshot?.deals ?? [])
    .filter((d) => CLOSED.has(d.stage) && d.id && !String(d.id).startsWith('crm:'))
    .filter((d) => { const t = Date.parse(d.close_date ?? ''); return !Number.isFinite(t) || t >= floor; })
    .map((d) => d.id);
  if (!ids.length) return [];
  try {
    const rows = await loadCloseDateRows(supabase, workspaceId, ids);
    return rows.filter((r) => r.entity_id && r.observed_at)
      .map((r) => ({ deal_id: r.entity_id, close_date: val(r.value) ?? null, changed_at: r.observed_at }));
  } catch {
    return null;
  }
}

export async function loadSyncedDeals(supabase, workspaceId, { now = Date.now(), scope = {} } = {}) {
  try {
    const sql = (query) => runReadonlySql(supabase, { workspaceId, query, limit: SQL_MAX_LIMIT, scope });
    const run = await sql(DEALS_SQL);
    if (!run?.ok) return null;
    const rows = rowsToObjects(run);
    const snap = syncedDealsSnapshot(rows, { now });
    if (!snap.deals.length) return null;
    const evidence = await loadTimingEvidence(supabase, workspaceId, rows, { sql }).catch(() => null);
    const withEvidence = evidence ? { ...snap, ...evidence } : { ...snap, caveats: ['The evidence on deal timing could not be read: buyer timing and close-date slips are not assessed.'] };
    return run.truncated ? { ...withEvidence, truncated: SQL_MAX_LIMIT } : withEvidence;
  } catch {
    return null;
  }
}
