// The Data model's synced tables (GET-1617): one per CRM object type the sync keeps in the warehouse
// (crm_raw_records, GET-1615), with how many rows it holds, the property keys it carries and the
// provider's last finished sync (crm_sync_runs). Read-only: only the sync writes these tables.
//
// Cheap on a big workspace, nothing here reads every row:
//   - the (provider, object_type) pairs come from a skip scan over the primary key
//     (workspace_id, provider, object_type, external_id): one `> last order by … limit 1` per value;
//   - rows is a `count` per pair on that same key prefix;
//   - the property keys come from a SAMPLE, the newest FIELD_SAMPLE rows by source_updated_at (the
//     crm_raw_records_updated index), not from every row's JSON. A key only older records carry can
//     be missing from `fields`; that is the price of not scanning 100k payloads per page view.
//   - last_fetched_at is the newest fetched_at in that same sample (every sync re-reads the records
//     that changed, so the newest-updated rows are the last fetched ones).
//
// Fails soft like the rest of the warehouse code: a database without the tables (the migration not
// applied, Postgres 42P01 / PostgREST PGRST205) reads as no synced tables. Other errors throw.
import type { SupabaseClient } from '@supabase/supabase-js';

export interface SyncedTable {
  provider: string;
  object_type: string;
  /** Rows the warehouse holds for this object type, archived ones included. */
  rows: number;
  /** Distinct property keys in the sample (see FIELD_SAMPLE), bodies left out (BODY_KEYS). */
  fields: number;
  /** Those keys, sorted. */
  keys: string[];
  last_fetched_at: string | null;
}

export interface SyncRunState {
  status: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface SyncedTables {
  tables: SyncedTable[];
  /** The latest finished run per provider. */
  runs: Record<string, SyncRunState>;
}

/** How many of the newest rows the property keys are read from. */
export const FIELD_SAMPLE = 200;
/** A guard on the skip scan: no workspace has more providers or object types than this. */
const MAX_DISTINCT = 64;
/** Providers whose last run is always looked up, even before any row landed (a first sync that failed). */
const WAREHOUSE_PROVIDERS = ['hubspot'];

/**
 * Message bodies, notes and call or meeting summaries on raw engagement rows (calls, emails, meetings,
 * notes). They stay behind the message privacy rules: never listed as a property and never returned
 * as a value here, the same as the model views carry no bodies.
 */
export const BODY_KEYS: ReadonlySet<string> = new Set([
  'hs_call_body', 'hs_email_text', 'hs_email_html', 'hs_meeting_body', 'hs_internal_meeting_notes',
  'hs_note_body', 'hs_ai_summary', 'hs_call_summary', 'hs_meeting_summary', 'hs_body_preview', 'hs_body_preview_html',
]);
const isBody = (k: string) => BODY_KEYS.has(k);

const MISSING = new Set(['42P01', 'PGRST205']);
const isMissing = (error: any) => MISSING.has(error?.code);

class TableMissing extends Error {}
const check = (error: any) => {
  if (!error) return;
  if (isMissing(error)) throw new TableMissing();
  throw Object.assign(new Error(`synced tables: ${error.message ?? error}`), { cause: error });
};

/** The distinct values of `column` under these equality filters, smallest first, by skip scan. */
async function distinct(supabase: SupabaseClient, column: 'provider' | 'object_type', eq: Record<string, string>): Promise<string[]> {
  const out: string[] = [];
  let after: string | null = null;
  for (let i = 0; i < MAX_DISTINCT; i++) {
    let q: any = supabase.from('crm_raw_records').select(column);
    for (const [k, v] of Object.entries(eq)) q = q.eq(k, v);
    if (after != null) q = q.gt(column, after);
    const { data, error } = await q.order(column, { ascending: true }).limit(1);
    check(error);
    const value = (data ?? [])[0]?.[column];
    if (typeof value !== 'string' || out.includes(value)) break;
    out.push(value);
    after = value;
  }
  return out;
}

async function tableOf(supabase: SupabaseClient, workspaceId: string, provider: string, objectType: string): Promise<SyncedTable> {
  const scope = (q: any) => q.eq('workspace_id', workspaceId).eq('provider', provider).eq('object_type', objectType);
  const [counted, sampled] = await Promise.all([
    scope(supabase.from('crm_raw_records').select('external_id', { count: 'exact', head: true })),
    scope(supabase.from('crm_raw_records').select('properties, fetched_at'))
      .order('source_updated_at', { ascending: false, nullsFirst: false })
      .limit(FIELD_SAMPLE),
  ]);
  check(counted.error);
  check(sampled.error);
  const keys = new Set<string>();
  let last: string | null = null;
  for (const r of (sampled.data ?? []) as { properties?: unknown; fetched_at?: string | null }[]) {
    if (r.properties && typeof r.properties === 'object' && !Array.isArray(r.properties)) for (const k of Object.keys(r.properties)) if (!isBody(k)) keys.add(k);
    if (r.fetched_at && (!last || r.fetched_at > last)) last = r.fetched_at;
  }
  return {
    provider, object_type: objectType,
    rows: typeof counted.count === 'number' ? counted.count : (sampled.data ?? []).length,
    fields: keys.size, keys: [...keys].sort(), last_fetched_at: last,
  };
}

/** The latest finished run for each provider, from crm_sync_runs. A missing table reads as none. */
async function lastRuns(supabase: SupabaseClient, workspaceId: string, providers: string[]): Promise<Record<string, SyncRunState>> {
  const runs: Record<string, SyncRunState> = {};
  for (const provider of providers) {
    const { data, error } = await supabase.from('crm_sync_runs').select('status, started_at, finished_at')
      .eq('workspace_id', workspaceId).eq('provider', provider).not('finished_at', 'is', null)
      .order('started_at', { ascending: false }).limit(1);
    if (isMissing(error)) return {};
    check(error);
    const row = (data ?? [])[0] as SyncRunState | undefined;
    if (row) runs[provider] = { status: row.status, started_at: row.started_at ?? null, finished_at: row.finished_at ?? null };
  }
  return runs;
}

/** Every synced table of a workspace and each provider's last finished sync. */
export async function listSyncedTables(supabase: SupabaseClient, workspaceId: string): Promise<SyncedTables> {
  let tables: SyncedTable[] = [];
  let providers: string[] = [];
  try {
    providers = await distinct(supabase, 'provider', { workspace_id: workspaceId });
    for (const provider of providers) {
      const types = await distinct(supabase, 'object_type', { workspace_id: workspaceId, provider });
      tables.push(...await Promise.all(types.map((t) => tableOf(supabase, workspaceId, provider, t))));
    }
  } catch (e) {
    if (!(e instanceof TableMissing)) throw e;
    tables = [];
    providers = [];
  }
  const runs = await lastRuns(supabase, workspaceId, [...new Set([...providers, ...WAREHOUSE_PROVIDERS])]);
  return { tables, runs };
}

// ── the rows of one synced table (the /data page's grid) ─────────────────────

export interface SyncedRowsQuery {
  limit?: number;
  offset?: number;
  /** Matched (ilike) against a few name-like properties only. */
  q?: string;
  /** A property key; only one the table's newest rows carry is accepted. */
  sort?: string;
  dir?: 'asc' | 'desc';
}

export interface SyncedRecord {
  id: string;
  properties: Record<string, unknown>;
  updated_at: string | null;
  archived: boolean;
}

export interface SyncedRows {
  provider: string;
  object_type: string;
  rows: SyncedRecord[];
  /** Every row that matches `q`, not only this page. */
  total: number;
  /** The columns: the property keys of the newest rows, bodies left out. */
  keys: string[];
  limit: number;
  offset: number;
  /** The sort that was applied: an allowlisted key, or null for newest first. */
  sort: string | null;
  dir: 'asc' | 'desc';
}

export const ROWS_PAGE = 50;
const ROWS_MAX = 200;
/** What a search matches: the names a CRM row carries, by object type. Fixed keys, never the caller's. */
export const SEARCH_KEYS = [
  'name', 'domain', 'dealname', 'email', 'firstname', 'lastname', 'company',
  'hs_call_title', 'hs_meeting_title', 'hs_email_subject', 'subject', 'hs_ticket_subject',
];
const SLUG = /^[a-z][a-z0-9_]{0,63}$/;
const KEY = /^[A-Za-z0-9_]{1,100}$/;

/** The search text, made safe for a PostgREST `or` filter: no list, quote or wildcard syntax, at most 100 characters. */
export function searchTerm(q: unknown): string {
  return typeof q === 'string' ? q.replace(/[,()*%\\"]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 100) : '';
}

const clean = (props: unknown): Record<string, unknown> => {
  if (!props || typeof props !== 'object' || Array.isArray(props)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(props as Record<string, unknown>)) if (!isBody(k)) out[k] = v;
  return out;
};

/**
 * One page of a synced table's rows, read-only. The sort key is allowlisted against the keys the
 * newest rows carry and goes to PostgREST as a column path, never into SQL text; the search is an
 * ilike over SEARCH_KEYS. JSON values sort as text (an amount "900" sorts after "1200"). Body keys
 * are stripped from every row. A database without the warehouse tables reads as an empty table.
 */
export async function listSyncedRows(
  supabase: SupabaseClient, workspaceId: string, provider: string, objectType: string, query: SyncedRowsQuery = {},
): Promise<SyncedRows> {
  const limit = Math.min(ROWS_MAX, Math.max(1, Math.floor(Number(query.limit) || ROWS_PAGE)));
  const offset = Math.max(0, Math.floor(Number(query.offset) || 0));
  const dir: 'asc' | 'desc' = query.dir === 'asc' ? 'asc' : 'desc';
  const empty: SyncedRows = { provider, object_type: objectType, rows: [], total: 0, keys: [], limit, offset, sort: null, dir };
  if (!SLUG.test(provider) || !SLUG.test(objectType)) return empty;
  try {
    const table = await tableOf(supabase, workspaceId, provider, objectType);
    // A key the newest rows carry, and a plain property name (HubSpot's are), so it is safe as a column path.
    const sort = typeof query.sort === 'string' && table.keys.includes(query.sort) && KEY.test(query.sort) ? query.sort : null;
    let q: any = supabase.from('crm_raw_records')
      .select('external_id, properties, source_updated_at, archived', { count: 'exact' })
      .eq('workspace_id', workspaceId).eq('provider', provider).eq('object_type', objectType);
    const term = searchTerm(query.q);
    if (term) q = q.or(SEARCH_KEYS.map((k) => `properties->>${k}.ilike.*${term}*`).join(','));
    q = sort
      ? q.order(`properties->>${sort}`, { ascending: dir === 'asc', nullsFirst: false })
      : q.order('source_updated_at', { ascending: dir === 'asc', nullsFirst: false });
    // A steady order inside equal values, so a page never repeats or skips a row.
    q = q.order('external_id', { ascending: true }).range(offset, offset + limit - 1);
    const { data, error, count } = await q;
    check(error);
    const rows = ((data ?? []) as any[]).map((r) => ({
      id: String(r.external_id), properties: clean(r.properties), updated_at: r.source_updated_at ?? null, archived: r.archived === true,
    }));
    return { ...empty, rows, total: typeof count === 'number' ? count : offset + rows.length, keys: table.keys, sort, dir };
  } catch (e) {
    if (e instanceof TableMissing) return empty;
    throw e;
  }
}
