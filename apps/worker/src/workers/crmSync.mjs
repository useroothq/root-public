// CRM auto-sync. Two schedules, one scope (apps/worker/src/index.mjs):
//
//   twice a day (02:00 / 14:00 UTC)  every CRM with auto_sync on: an incremental pull from
//                                    crm_sync_configs.last_synced_at. For HubSpot that is the full
//                                    verdict scope: deals, their companies and customers, the people
//                                    on the deals, the company hierarchy and commerce.
//   every hour (:30)                 HubSpot only, once its first import landed: deals and in-scope
//                                    companies (with the people on changed deals), from
//                                    crm_sync_configs.deals_synced_at.
//
// Both read through syncCrmProvider (@useroothq/core), so both read exactly what the connect read: the
// scope lives in one place and cannot drift. HubSpot's own conversations are read only when the
// workspace turned crm_sync_configs.sync_engagements on.
//
// Quiet by design: a cursor moves only on a clean run (crmCursorAfterRun); errors are logged to
// workspace_system_log so the UI can show them, never thrown. A config already syncing in this
// process is skipped, so the hourly run never overlaps a long twice-daily one.

import { withoutLapsedTrials } from '../lib/trialGate.mjs';
import { getSupabaseClient, syncCrmProvider, logWorkerRun, writePrimaryPipelineRef, ensureHubspotPortal, salesforceAccess, crmCursorAfterRun, crmPropertySetKey } from '@useroothq/core';
import { decrypt } from '../utils/encryption.mjs';

const PROVIDERS = ['hubspot', 'pipedrive', 'attio', 'salesforce'];

function tokenForProvider(provider, creds) {
  // Each CRM stores its access key under different field names.
  const firstNonEmpty = Object.values(creds).find(v => typeof v === 'string' && v.length > 0);
  if (provider === 'hubspot')   return creds.access_token || creds.api_key || firstNonEmpty || null;
  if (provider === 'pipedrive') return creds.api_token   || creds.api_key || firstNonEmpty || null;
  if (provider === 'attio')     return creds.api_key     || creds.access_token || firstNonEmpty || null;
  return firstNonEmpty || null;
}

/**
 * Where a scheduled run starts (GET-1816). The hourly deal run keeps its own cursor; until it has one it
 * starts from the twice-daily one. The twice-daily run pulls everything once when the fields the sync asks
 * for changed since its last pull (or it never recorded them), so a field added to the code reaches the
 * records nobody touched in the CRM. A database without the column (migration by hand) is never forced.
 * -> { since, fieldsKey, fieldsChanged }. Pure.
 */
export function syncWindow(cfg, { provider, dealsTier = false, fieldsKey = crmPropertySetKey(provider) } = {}) {
  const tracked = !dealsTier && !!fieldsKey && Object.prototype.hasOwnProperty.call(cfg ?? {}, 'synced_properties_key');
  const fieldsChanged = tracked && cfg.synced_properties_key !== fieldsKey;
  const since = fieldsChanged ? null : dealsTier ? (cfg.deals_synced_at || cfg.last_synced_at) : cfg.last_synced_at;
  return { since, fieldsKey, fieldsChanged };
}

function decryptAll(encryptedCreds) {
  const out = {};
  for (const [k, v] of Object.entries(encryptedCreds || {})) {
    if (typeof v !== 'string') continue;
    try { out[k] = decrypt(v); } catch { out[k] = v; }
  }
  return out;
}

async function logSysEvent(supabase, workspaceId, source, eventType, summary, metadata) {
  try {
    await supabase.from('workspace_system_log').insert({
      workspace_id: workspaceId,
      source,
      event_type: eventType,
      summary,
      metadata: metadata || {},
      occurred_at: new Date().toISOString(),
    });
  } catch { /* non-critical */ }
}

/** Config ids syncing in this process right now. */
const running = new Set();

async function syncOneConfig(supabase, cfg, { tier = 'full' } = {}) {
  const provider = cfg.provider;
  if (!PROVIDERS.includes(provider)) return;
  if (running.has(cfg.id)) {
    console.log(`[CRM_SYNC] ${provider} ${cfg.id}: still syncing, ${tier} run skipped`);
    return;
  }
  running.add(cfg.id);
  try {
    await syncConfigNow(supabase, cfg, { tier });
  } finally {
    running.delete(cfg.id);
  }
}

async function syncConfigNow(supabase, cfg, { tier }) {
  const provider = cfg.provider;
  const dealsTier = tier === 'deals';

  // Resolve credentials from the connection row
  const { data: conn } = await supabase
    .from('workflow_provider_connections')
    .select('encrypted_credentials')
    .eq('id', cfg.connection_id)
    .maybeSingle();
  if (!conn?.encrypted_credentials) {
    await logSysEvent(supabase, cfg.workspace_id, provider, 'sync_failed',
      `${provider}: no credentials on connection`, { trigger: 'auto' });
    return;
  }
  const creds = decryptAll(conn.encrypted_credentials);
  // Salesforce: refresh the short-lived token and pack it with the org's host (GET-853).
  let token;
  try {
    token = provider === 'salesforce' ? await salesforceAccess(creds) : tokenForProvider(provider, creds);
  } catch (err) {
    await logSysEvent(supabase, cfg.workspace_id, provider, 'sync_failed',
      `${provider}: ${err?.message || err}`, { trigger: 'auto', error: String(err?.message || err) });
    return;
  }
  if (!token) {
    await logSysEvent(supabase, cfg.workspace_id, provider, 'sync_failed',
      `${provider}: credential field missing`, { trigger: 'auto' });
    return;
  }

  // "Open in HubSpot" needs the portal id and its UI domain; learn them once per connection.
  // Best-effort and read-only against HubSpot: it never delays or fails the sync.
  if (provider === 'hubspot') await ensureHubspotPortal(supabase, cfg.id, token).catch(() => null);

  const startedAt = new Date().toISOString();
  const { since, fieldsKey, fieldsChanged } = syncWindow(cfg, { provider, dealsTier });
  let result;
  try {
    result = await syncCrmProvider(
      supabase,
      cfg.workspace_id,
      provider,
      token,
      since,   // null on the first run → the whole scope, paged
      // The run's crm_sync_runs row names what started it (GET-1615), as the system log does.
      dealsTier ? { tier: 'deals', trigger: 'auto_deals' } : { trigger: 'auto' },
    );
  } catch (err) {
    await logSysEvent(supabase, cfg.workspace_id, provider, 'sync_failed',
      `${provider}: ${err?.message || err}`,
      { trigger: 'auto', error: String(err?.message || err) });
    return;
  }

  const totalNew = result.contacts.inserted + result.companies.inserted + result.deals.inserted;
  const totalUp  = result.contacts.updated  + result.companies.updated  + result.deals.updated;
  const totalFetched = result.contacts.fetched + result.companies.fetched + result.deals.fetched;

  // Advance the sync cursor only on a clean run; if any sub-fetch errored,
  // we'll retry next tick with the same `since` so nothing is missed.
  //
  // A run that hit the page cap is not clean either: advancing to startedAt would skip
  // every record past the cap forever (next tick only asks for records modified after
  // now). Resume from the newest record actually seen, or hold the cursor if the provider
  // can't tell us where that is.
  const truncated = result.truncated?.length > 0;
  const next = crmCursorAfterRun(result, startedAt, { since });
  const patch = dealsTier
    ? { ...(next ? { deals_synced_at: next } : {}) }
    : {
        contacts_synced: (cfg.contacts_synced || 0) + result.contacts.inserted + result.companies.inserted,
        updated_at:      new Date().toISOString(),
        ...(next ? { last_synced_at: next } : {}),
      };

  // An empty patch (the hourly run held its cursor) writes nothing. The hourly cursor is its own
  // column, so a database without it (migration by hand) only costs the hourly run a longer window.
  const { error: patchErr } = Object.keys(patch).length
    ? await supabase.from('crm_sync_configs').update(patch).eq('id', cfg.id)
    : { error: null };
  if (patchErr) {
    // A silently failed patch means the cursor never advances and every tick re-pulls the same
    // window while still logging success. Surface it rather than dropping it.
    await logSysEvent(supabase, cfg.workspace_id, provider, 'sync_partial',
      `${provider}: sync config not updated — ${patchErr.message}`, { trigger: 'auto', error: patchErr.message });
  }

  // The primary pipeline goes in its OWN write, after the cursor has landed: the column comes
  // from a hand-applied migration, and PostgREST rejects a whole body that names a column it
  // does not know. Losing the ref costs one unscoped funnel; losing the cursor stalls the sync.
  await writePrimaryPipelineRef(supabase, cfg.workspace_id, provider, result.primaryPipelineRef);

  // The fields this pull asked for, once it ran without errors: the next run is incremental again.
  // Its own write too, so a database without the column never loses the cursor over it.
  if (fieldsChanged && !result.errors.length) {
    await supabase.from('crm_sync_configs').update({ synced_properties_key: fieldsKey }).eq('id', cfg.id).then(() => {}, () => {});
  }

  // Deals that resolved to no account are reported explicitly. An unlinked deal still
  // syncs, but its amount is unreachable from the account, so it contributes nothing to the
  // forecast — a silent zero is exactly the failure worth surfacing here. A run where every
  // deal is unlinked means the provider's association lookup is not working.
  const unlinked = result.deals?.unlinked ?? 0;
  const summary =
    `${provider} ${dealsTier ? 'hourly deal ' : ''}${fieldsChanged ? 'full (the synced fields changed) ' : ''}sync — fetched ${totalFetched} (c:${result.contacts.fetched} co:${result.companies.fetched} d:${result.deals.fetched}), ` +
    `${totalNew} new, ${totalUp} updated` +
    ((result.deals?.history || result.contacts?.history)
      ? ` · history: ${result.deals.history} deal + ${result.contacts.history} contact change(s)` : '') +
    (unlinked ? ` · ${unlinked} deal(s) not linked to an account` : '') +
    (Object.keys(result.engagements ?? {}).length
      ? ` · engagements: ${Object.entries(result.engagements).map(([k, v]) => `${k} ${v.logged}/${v.fetched}`).join(', ')}` : '') +
    (truncated ? ` · hit page cap on ${result.truncated.join(', ')}, resumes next tick` : '') +
    (result.warnings?.length ? ` · warnings: ${result.warnings.length}` : '') +
    (result.errors.length ? ` · errors: ${result.errors.length}` : '');
  await logSysEvent(supabase, cfg.workspace_id, provider,
    result.errors.length ? 'sync_partial' : 'sync_complete',
    summary,
    { trigger: dealsTier ? 'auto_deals' : 'auto', ...result });
}

async function runConfigs(supabase, configs, tier) {
  let ran = 0;
  for (const cfg of await withoutLapsedTrials(supabase, configs)) {
    const cfgStart = new Date();
    try {
      await syncOneConfig(supabase, cfg, { tier });
      ran++;
      await logWorkerRun(supabase, {
        worker: 'crm_sync',
        workspaceId: cfg.workspace_id,
        status: 'success',
        summary: `${cfg.provider} ${tier === 'deals' ? 'hourly deal sync' : 'auto-sync'}`,
        details: { provider: cfg.provider, config_id: cfg.id, tier },
        startedAt: cfgStart,
      });
    } catch (err) {
      console.error('[CRM_SYNC] config', cfg.id, 'failed:', err?.message || err);
      await logWorkerRun(supabase, {
        worker: 'crm_sync',
        workspaceId: cfg.workspace_id,
        status: 'error',
        summary: `${cfg.provider} ${tier === 'deals' ? 'hourly deal sync' : 'auto-sync'} failed`,
        details: { provider: cfg.provider, config_id: cfg.id, tier },
        error: err?.message || String(err),
        startedAt: cfgStart,
      });
    }
  }
  return ran;
}

/** Every auto-sync config. `*`, so a column a hand-applied migration has not added yet never fails the read. */
async function autoSyncConfigs(supabase, providers) {
  const { data, error } = await supabase
    .from('crm_sync_configs')
    .select('*')
    .eq('auto_sync', true)
    .in('provider', providers);
  // Schema not applied yet — skip silently.
  if (error?.code === '42P01' || error?.code === 'PGRST205') return [];
  if (error) throw error;
  return data ?? [];
}

/** Twice a day: every CRM, the full scope. */
export async function runCrmAutoSync() {
  const supabase = getSupabaseClient();
  try {
    const configs = await autoSyncConfigs(supabase, PROVIDERS);
    if (!configs.length) return;
    const ran = await runConfigs(supabase, configs, 'full');
    if (ran) console.log(`[CRM_SYNC] ran ${ran} auto-sync(s)`);
  } catch (err) {
    console.error('[CRM_SYNC] sweep error:', err?.message || err);
  }
}

/**
 * Hourly: HubSpot deals and in-scope companies, the same scope as the twice-daily run. Only for a
 * workspace whose first import landed (last_synced_at set): before that, the connect is still
 * reading, and an hourly run would read the same deals beside it.
 */
export async function runCrmDealSync() {
  const supabase = getSupabaseClient();
  try {
    const configs = (await autoSyncConfigs(supabase, ['hubspot'])).filter(c => c.last_synced_at);
    if (!configs.length) return;
    const ran = await runConfigs(supabase, configs, 'deals');
    if (ran) console.log(`[CRM_SYNC] ran ${ran} hourly deal sync(s)`);
  } catch (err) {
    console.error('[CRM_SYNC] hourly sweep error:', err?.message || err);
  }
}

/** For tests: one config, one tier. */
export { syncOneConfig as _syncOneConfig };
