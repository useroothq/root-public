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
import { rowsToObjects } from './gtmAudit/snapshot.mjs';
import { SYNCED_SOURCE } from './agentCrm.mjs';

const DEALS_SQL = `select entity_id, crm_id, name, amount, currency, stage, stage_label, close_date, opened_at, owner_id, archived,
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
    archived: r.archived === true,
    stage_probability: num(r.stage_probability),
    forecast_category: text(r.forecast_category), next_step: text(r.next_step)?.split(/\r?\n/)[0] ?? null, next_step_at: text(r.next_step_at),
  }));
  return { source: SYNCED_SOURCE, as_of: new Date(now).toISOString(), deals };
}

/**
 * The synced deals, or null when the warehouse holds none (no CRM synced, the warehouse not set up, or a read
 * that failed): the caller then keeps the account forecast.
 */
export async function loadSyncedDeals(supabase, workspaceId, { now = Date.now(), scope = {} } = {}) {
  try {
    const run = await runReadonlySql(supabase, { workspaceId, query: DEALS_SQL, limit: SQL_MAX_LIMIT, scope });
    if (!run?.ok) return null;
    const snap = syncedDealsSnapshot(rowsToObjects(run), { now });
    if (!snap.deals.length) return null;
    return run.truncated ? { ...snap, truncated: SQL_MAX_LIMIT } : snap;
  } catch {
    return null;
  }
}
