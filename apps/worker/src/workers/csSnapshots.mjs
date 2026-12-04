// Customer Success: a daily memory of what the CRM overwrites (Phase 5, 2026-10-02).
//
// Two CS fields only ever exist as "now" in the CRM:
//
//   active users   `cs.active_users_30d`, one number the CRM recomputes and overwrites.
//                  "Fewer people log in than a month ago" is the sentence a CS rep needs, and no
//                  single value can say it. So once a day every customer's count is kept, and the
//                  Customers page reads the trend as today minus ~30 days ago (csHealth.mjs
//                  activeUsersTrend). Null until a month of history exists; never a guess.
//
//   the CS owner   `cs.owner_external_id`, an owner picklist. A change of CS owner IS a handoff: the new owner
//                  inherits the account and every promise made on it. The sync keeps property
//                  history for contacts and deals, not companies, so yesterday's snapshot is the
//                  only "before" there is. When the owner changes, or is set where there was none,
//                  this files an unacknowledged lifecycle_event with reason `cs_owner_change`,
//                  naming both people, once per account and new owner (dedupe_key).
//
// Reads entity_list_rows.cs (the bag the sync projects, keyed without `cs.`), writes
// cs_metric_snapshots and lifecycle_events. No CRM call, no model call, no claim write: a snapshot
// is our own memory of the CRM's number, not a fact about the customer.
//
// The first run is a baseline and files nothing: with no "before", every assigned owner would read
// as newly set and the Handoffs tab would fill with the whole book. An account seen for the first
// time later (a new customer, a bag that just landed) is a baseline for that account the same way.

import { getSupabaseClient, logWorkerRun } from '@useroothq/core';

const PAGE = 1000;
// How far back "yesterday" may be. The job can miss a day (a deploy, a crash); past two weeks the
// comparison is no longer "what changed", so it starts a fresh baseline instead.
const OWNER_LOOKBACK_DAYS = 14;
// A year of trend plus slack. Older rows answer no question the page asks.
const RETAIN_DAYS = 400;
const DAY = 86_400_000;

class MissingTable extends Error {}
// A table or column the hand-applied migration has not created yet: 42P01 / 42703 from Postgres,
// PGRST204 / PGRST205 from PostgREST's schema cache.
const isMissing = (e) => /42P01|42703|PGRST20[45]|does not exist|Could not find the/i
  .test(`${e?.message ?? e} ${e?.code ?? ''}`);
// The columns exist but the unique index does not: ON CONFLICT has nothing to match.
const noConflictTarget = (e) => /42P10|no unique or exclusion constraint/i.test(`${e?.message ?? e} ${e?.code ?? ''}`);

const str = (v) => { const s = v == null ? '' : String(v).trim(); return s || null; };
export const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);

/** Who the CS owner is, as a stable key plus what a person reads. Pure. */
export function ownerOf(cs) {
  const id = str(cs?.owner_external_id);
  const email = str(cs?.owner_email)?.toLowerCase() ?? null;
  const name = str(cs?.owner_name);
  // The CRM's owner id first: a name is re-spelled and an email changes, and either would read as
  // a handoff that never happened.
  const key = id ? `id:${id}` : email ? `email:${email}` : name ? `name:${name.toLowerCase()}` : null;
  return { key, name: name ?? email ?? null, email };
}

/**
 * Today's snapshot rows for a workspace's customers. Pure.
 *
 * Customers only (`cs.status` client): a cancelled account has no owner to hand to and no users to
 * trend. An unassigned customer still gets a `cs_owner` row with no owner, which is what lets the
 * first assignment read as a handoff tomorrow.
 */
export function snapshotRows(workspaceId, rows, day) {
  const out = [];
  for (const r of rows ?? []) {
    const cs = r?.cs && typeof r.cs === 'object' ? r.cs : null;
    if (!r?.entity_id || String(cs?.status ?? '').toLowerCase() !== 'client') continue;
    const raw = cs.active_users_30d;
    const users = raw == null || raw === '' ? null : Number(raw);
    if (users != null && Number.isFinite(users)) {
      out.push({ workspace_id: workspaceId, entity_id: r.entity_id, metric: 'active_users_30d', captured_on: day, value: users, value_text: null, meta: null });
    }
    const o = ownerOf(cs);
    out.push({
      workspace_id: workspaceId, entity_id: r.entity_id, metric: 'cs_owner', captured_on: day,
      value: null, value_text: o.key, meta: o.key ? { name: o.name, email: o.email } : null,
    });
  }
  return out;
}

/**
 * The handoffs a change of CS owner calls for. Pure.
 *
 * @param current   today's cs_owner rows (snapshotRows output, metric cs_owner)
 * @param previous  Map entity → the latest earlier cs_owner snapshot { value_text, meta }
 * @param existing  Set of `${entity}|${dedupe_key}` already filed: one event per account and new owner
 * @param stages    Map entity → the account's current lifecycle stage (latest event's to_stage)
 *
 * An owner change never moves the account's lifecycle stage (from_stage = to_stage); it is a change
 * of hands inside Customer Success. A first assignment is Sales handing to CS.
 */
export function ownerHandoffs({ workspaceId, current, previous, existing = new Set(), stages = new Map() }) {
  const seen = new Set(existing);
  const events = [];
  for (const row of current ?? []) {
    if (row?.metric && row.metric !== 'cs_owner') continue;
    const to = row?.value_text ?? null;
    if (!to) continue;                                  // unassigned now: nobody to hand it to
    const before = previous.get(row.entity_id);
    if (!before) continue;                              // no "before": a baseline, not a handoff
    if ((before.value_text ?? null) === to) continue;
    const dedupe = `cs_owner:${to}`;
    if (seen.has(`${row.entity_id}|${dedupe}`)) continue;
    seen.add(`${row.entity_id}|${dedupe}`);
    const firstSet = !before.value_text;
    const toName = row.meta?.name ?? null;
    const fromName = firstSet ? null : (before.meta?.name ?? null);
    const stage = stages.get(row.entity_id) ?? (firstSet ? 'handoff' : 'active_customer');
    events.push({
      workspace_id: workspaceId, company_id: row.entity_id,
      from_stage: stage, to_stage: stage,
      from_dept: firstSet ? 'sales' : 'customer_success', to_dept: 'customer_success',
      reason: 'cs_owner_change',
      note: firstSet
        ? `CS owner set to ${toName ?? 'a new owner'} in the CRM`
        : `CS owner changed in the CRM from ${fromName ?? 'the previous owner'} to ${toName ?? 'a new owner'}`,
      from_owner: fromName, to_owner: toName,
      dedupe_key: dedupe,
    });
  }
  return events;
}

async function pageAll(make) {
  const out = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await make(from, from + PAGE - 1);
    if (error) { if (isMissing(error)) throw new MissingTable(error.message); throw new Error(error.message); }
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

async function customerRows(supabase, ws) {
  return pageAll((from, to) => supabase.from('entity_list_rows').select('entity_id, cs')
    .eq('workspace_id', ws).eq('kind', 'account').eq('cs->>status', 'client')
    .order('entity_id', { ascending: true }).range(from, to));
}

/** entity → the latest cs_owner snapshot before today, within the lookback. */
async function previousOwners(supabase, ws, today) {
  const since = utcDay(Date.parse(today) - OWNER_LOOKBACK_DAYS * DAY);
  const rows = await pageAll((from, to) => supabase.from('cs_metric_snapshots')
    .select('entity_id, captured_on, value_text, meta')
    .eq('workspace_id', ws).eq('metric', 'cs_owner')
    .gte('captured_on', since).lt('captured_on', today)
    .order('entity_id').order('captured_on', { ascending: false }).range(from, to));
  const out = new Map();
  for (const r of rows) if (!out.has(r.entity_id)) out.set(r.entity_id, r);
  return out;
}

async function inChunks(ids, size, fn) {
  for (let i = 0; i < ids.length; i += size) await fn(ids.slice(i, i + size));
}

/** One workspace: write today's snapshots, file any owner handoffs, prune old rows. */
export async function snapshotWorkspace(supabase, ws, { now = Date.now() } = {}) {
  const today = utcDay(now);
  const rows = await customerRows(supabase, ws);
  const out = { customers: rows.length, snapshots: 0, handoffs: 0 };
  if (!rows.length) return out;

  const snaps = snapshotRows(ws, rows, today);
  const users = snaps.filter(s => s.metric === 'active_users_30d');
  const owners = snaps.filter(s => s.metric === 'cs_owner');
  const write = async (list) => {
    for (let i = 0; i < list.length; i += 500) {
      const { error } = await supabase.from('cs_metric_snapshots')
        .upsert(list.slice(i, i + 500), { onConflict: 'workspace_id,entity_id,metric,captured_on' });
      if (error) { if (isMissing(error)) throw new MissingTable(error.message); throw new Error(error.message); }
      out.snapshots += Math.min(500, list.length - i);
    }
  };

  // "Before" is strictly earlier days, so a second run on the same day compares with yesterday.
  const previous = await previousOwners(supabase, ws, today);
  await write(users);

  // The owner snapshot is written only once its handoffs are filed. Written first, a failed insert
  // would lose the handoff for good: tomorrow's "before" would already be the new owner.
  let ownersSettled = true;
  const candidates = ownerHandoffs({ workspaceId: ws, current: owners, previous });
  if (candidates.length) {
    const ids = [...new Set(candidates.map(e => e.company_id))];
    const existing = new Set();
    const stages = new Map();
    try {
      await inChunks(ids, 200, async (chunk) => {
        const { data, error } = await supabase.from('lifecycle_events')
          .select('company_id, to_stage, dedupe_key, created_at')
          .eq('workspace_id', ws).in('company_id', chunk)
          .order('created_at', { ascending: false });
        if (error) { if (isMissing(error)) throw new MissingTable(error.message); throw new Error(error.message); }
        for (const e of data ?? []) {
          if (!stages.has(e.company_id)) stages.set(e.company_id, e.to_stage);
          if (e.dedupe_key) existing.add(`${e.company_id}|${e.dedupe_key}`);
        }
      });
      const filed = ownerHandoffs({ workspaceId: ws, current: owners.filter(c => ids.includes(c.entity_id)), previous, existing, stages });
      if (filed.length) {
        // The unique index on (workspace_id, company_id, dedupe_key) is the last word on "never
        // twice", even against a run racing this one.
        let { error } = await supabase.from('lifecycle_events')
          .upsert(filed, { onConflict: 'workspace_id,company_id,dedupe_key', ignoreDuplicates: true });
        // Without the index, the read above is the only guard, and it already dropped what was filed.
        if (error && noConflictTarget(error)) ({ error } = await supabase.from('lifecycle_events').insert(filed));
        if (error) { if (isMissing(error)) throw new MissingTable(error.message); throw new Error(error.message); }
        out.handoffs = filed.length;
      }
    } catch (err) {
      if (err instanceof MissingTable) {
        // Before the migration there is nowhere to file a handoff. The baseline keeps moving, so
        // the first change after the migration is caught; changes before it are not.
        console.warn('[CS_SNAPSHOTS] ws=%s: lifecycle_events has no dedupe_key/from_owner yet (apply 2026_10_02_cs_metric_snapshots.sql); handoffs skipped', ws);
      } else {
        ownersSettled = false;
        out.handoff_error = String(err?.message || err);
        console.error('[CS_SNAPSHOTS] ws=%s handoffs (retried next run): %s', ws, out.handoff_error);
      }
    }
  }
  if (ownersSettled) await write(owners);

  const { error: pruneErr } = await supabase.from('cs_metric_snapshots').delete()
    .eq('workspace_id', ws).lt('captured_on', utcDay(now - RETAIN_DAYS * DAY));
  if (pruneErr) console.warn('[CS_SNAPSHOTS] ws=%s prune: %s', ws, pruneErr.message);
  return out;
}

/** The workspaces with a CRM connected: the only ones with a `cs` bag to read. */
async function crmWorkspaceIds(supabase) {
  const { data, error } = await supabase.from('crm_sync_configs').select('workspace_id');
  if (error) { console.warn('[CS_SNAPSHOTS] workspace list: %s', error.message); return []; }
  return [...new Set((data ?? []).map(r => r.workspace_id).filter(Boolean))];
}

export async function runCsSnapshots({ workspaceIds = null, now = Date.now() } = {}) {
  const supabase = getSupabaseClient();
  const totals = { workspaces: 0, snapshots: 0, handoffs: 0 };
  for (const ws of workspaceIds ?? await crmWorkspaceIds(supabase)) {
    const startedAt = new Date();
    try {
      const r = await snapshotWorkspace(supabase, ws, { now });
      if (!r.customers) continue;
      totals.workspaces += 1; totals.snapshots += r.snapshots; totals.handoffs += r.handoffs;
      console.log('[CS_SNAPSHOTS] ws=%s %s', ws, JSON.stringify(r));
      await logWorkerRun(supabase, {
        worker: 'cs_snapshots', workspaceId: ws, status: r.handoff_error ? 'error' : 'success',
        summary: `${r.customers} customers snapshotted${r.handoffs ? `, ${r.handoffs} CS owner handoff${r.handoffs === 1 ? '' : 's'} filed` : ''}`,
        details: r, error: r.handoff_error ?? null, startedAt,
      });
    } catch (err) {
      if (err instanceof MissingTable) {
        // The table is applied by hand; until it is, there is nowhere to write for anyone.
        console.warn('[CS_SNAPSHOTS] skipped: cs_metric_snapshots does not exist yet (apply 2026_10_02_cs_metric_snapshots.sql)');
        return totals;
      }
      console.error('[CS_SNAPSHOTS] ws=%s: %s', ws, err?.message || err);
    }
  }
  console.log(`[CS_SNAPSHOTS] done: ${totals.snapshots} snapshots across ${totals.workspaces} workspaces, ${totals.handoffs} handoffs`);
  return totals;
}
