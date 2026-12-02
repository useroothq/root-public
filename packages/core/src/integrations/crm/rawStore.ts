// The warehouse's raw layer (GET-1615): every CRM record a sync reads, kept as the provider sent it,
// its property history, and one row per sync run. The typed model tables people query are built on
// top of this; this layer is only ever written by the sync and never edited (deals are born in the
// CRM, Root mirrors them).
//
// Three tables, all in `public` (the schema baseline, drift check, grants and PostgREST only know
// `public`): crm_raw_records (the latest version of each record), crm_raw_property_history (one row
// per property change), crm_sync_runs (start, end, counts, status). Migration:
// supabase/migrations/2026_11_27_crm_warehouse_raw.sql, applied by hand like every migration, so
// every write here fails soft: a database without the tables syncs exactly as before.
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';

// ── the raw object behind a mapped record ───────────────────────────────────

// The fetchers map a provider object into our own shape page by page. The raw object rides along in
// a WeakMap, so the mapped record's shape (and everything that serialises it) is unchanged.
const RAW_OF = new WeakMap<object, unknown>();

/** Remember `raw` as the object `mapped` was built from. Returns `mapped`. */
export function keepRaw<T>(mapped: T, raw: unknown): T {
  if (mapped && typeof mapped === 'object' && raw && typeof raw === 'object') RAW_OF.set(mapped as unknown as object, raw);
  return mapped;
}

/** The provider object a mapped record was built from, or null. */
export function rawOf(record: unknown): any {
  return record && typeof record === 'object' ? (RAW_OF.get(record as object) ?? null) : null;
}

/** The object type a pager kind stores as: the deal roster is a read of contacts. */
export function rawObjectType(kind: string): string {
  return kind === 'contact_roster' ? 'contacts' : kind;
}

// ── rows ────────────────────────────────────────────────────────────────────

export interface RawRecordRow {
  workspace_id: string;
  provider: string;
  object_type: string;
  external_id: string;
  properties: Record<string, unknown>;
  source_created_at: string | null;
  source_updated_at: string | null;
  archived: boolean;
  payload_hash: string;
  fetched_at: string;
}

/** JSON with sorted keys, so the same payload always hashes the same. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') return `{${Object.keys(v as object).sort().map(k => `${JSON.stringify(k)}:${canonical((v as any)[k])}`).join(',')}}`;
  return JSON.stringify(v ?? null);
}

const isoOrNull = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v : null);

/**
 * Text as Postgres will store it. Postgres refuses a NUL character in text and JSONB, and JSON with a
 * lone half of a UTF-16 surrogate pair (a preview cut in the middle of an emoji); either one fails the
 * whole upsert batch it rides in. NULs are dropped and a lone half becomes U+FFFD. Pure.
 */
function pgText(v: string): string {
  return v.replace(/\u0000/g, '').replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD');
}

/** pgText over every string in a JSON value, keys included. Pure. */
function pgSafe(v: unknown): unknown {
  if (typeof v === 'string') return pgText(v);
  if (Array.isArray(v)) return v.map(pgSafe);
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v as Record<string, unknown>)) out[pgText(k)] = pgSafe(x);
    return out;
  }
  return v;
}

/** Provider objects ({ id, properties, createdAt?, updatedAt?, archived? }) → raw rows. Records with no id are left out. Pure. */
export function rawRecordRows(workspaceId: string, provider: string, objectType: string, raws: unknown[], fetchedAt: string): RawRecordRow[] {
  const rows: RawRecordRow[] = [];
  for (const r of raws as any[]) {
    if (!r || r.id == null || r.id === '') continue;
    const properties = (r.properties && typeof r.properties === 'object' ? pgSafe(r.properties) : {}) as Record<string, any>;
    rows.push({
      workspace_id: workspaceId,
      provider,
      object_type: objectType,
      external_id: String(r.id),
      properties,
      source_created_at: isoOrNull(r.createdAt) ?? isoOrNull(properties.createdate),
      source_updated_at: isoOrNull(r.updatedAt) ?? isoOrNull(properties.hs_lastmodifieddate) ?? isoOrNull(properties.lastmodifieddate),
      archived: r.archived === true,
      payload_hash: createHash('sha1').update(canonical(properties)).digest('hex'),
      fetched_at: fetchedAt,
    });
  }
  return rows;
}

export interface RawHistoryRow {
  workspace_id: string; provider: string; object_type: string; external_id: string;
  property: string; value: string | null; changed_at: string;
  source_type: string | null; source_id: string | null; fetched_at: string;
}

/** One record's propertiesWithHistory → one row per change. Entries with no timestamp are left out. Pure. */
export function rawHistoryRows(
  workspaceId: string, provider: string, objectType: string, externalId: string,
  history: Record<string, { value?: unknown; timestamp?: string; sourceType?: string; sourceId?: string }[]> | null | undefined,
  fetchedAt: string,
): RawHistoryRow[] {
  const rows: RawHistoryRow[] = [];
  for (const [property, entries] of Object.entries(history ?? {})) {
    for (const e of entries ?? []) {
      const changedAt = isoOrNull(e?.timestamp);
      if (!changedAt) continue;
      rows.push({
        workspace_id: workspaceId, provider, object_type: objectType, external_id: String(externalId),
        property: pgText(property), value: e.value == null ? null : pgText(String(e.value)), changed_at: changedAt,
        source_type: e.sourceType ?? null, source_id: e.sourceId ?? null, fetched_at: fetchedAt,
      });
    }
  }
  return rows;
}

/** What a finished run records: counts per kind, how many warnings, and its status. Pure. */
export function syncRunSummary(result: {
  contacts?: object; companies?: object; deals?: object; engagements?: object; commerce?: object;
  errors?: string[]; warnings?: string[]; truncated?: string[];
}): { status: 'success' | 'partial' | 'failed'; counts: Record<string, unknown>; errors: string[]; warnings: number; truncated: string[] } {
  const errors = result.errors ?? [];
  const truncated = result.truncated ?? [];
  return {
    status: errors.length ? 'failed' : truncated.length ? 'partial' : 'success',
    counts: { contacts: result.contacts ?? {}, companies: result.companies ?? {}, deals: result.deals ?? {}, engagements: result.engagements ?? {}, commerce: result.commerce ?? {} },
    errors: errors.slice(0, 20),
    warnings: (result.warnings ?? []).length,
    truncated,
  };
}

// ── writes, all soft ────────────────────────────────────────────────────────

const MISSING = new Set(['42P01', 'PGRST205']);
const CHUNK = 500;

/**
 * A writer for one sync run. Every method fails soft: the first failure is reported once through
 * `warn`, and a missing table (the migration not applied yet) turns the writer off for the run.
 */
export function rawWriter(supabase: SupabaseClient, warn: (message: string) => void) {
  let off = false;
  let warned = false;
  const fail = (what: string, error: any) => {
    if (MISSING.has(error?.code)) off = true;
    if (!warned) { warned = true; warn(`warehouse: ${what}: ${error?.message ?? error}`); }
  };
  const upsert = async (table: string, rows: object[], onConflict: string): Promise<number> => {
    if (off || !rows.length) return 0;
    let written = 0;
    for (let i = 0; i < rows.length && !off; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      try {
        const { error } = await supabase.from(table).upsert(chunk, { onConflict });
        if (error) { fail(table, error); break; }
        written += chunk.length;
      } catch (e) { fail(table, e); break; }
    }
    return written;
  };
  return {
    records: (rows: RawRecordRow[]) => upsert('crm_raw_records', rows, 'workspace_id,provider,object_type,external_id'),
    history: (rows: RawHistoryRow[]) => upsert('crm_raw_property_history', rows, 'workspace_id,provider,object_type,external_id,property,changed_at'),
    /** Open a run. Returns its id, or null when it could not be recorded. */
    async start(run: { workspace_id: string; provider: string; trigger: string | null; tier: string | null; since: string | null; started_at: string }): Promise<string | null> {
      if (off) return null;
      const id = (globalThis.crypto as Crypto).randomUUID();
      try {
        const { error } = await supabase.from('crm_sync_runs').insert({ id, status: 'running', ...run });
        if (error) { fail('crm_sync_runs', error); return null; }
        return id;
      } catch (e) { fail('crm_sync_runs', e); return null; }
    },
    async finish(id: string | null, summary: ReturnType<typeof syncRunSummary>, rawRecords: number, finishedAt: string): Promise<void> {
      if (!id) return;
      try {
        const { error } = await supabase.from('crm_sync_runs').update({
          status: summary.status, finished_at: finishedAt, counts: summary.counts, errors: summary.errors,
          warnings: summary.warnings, truncated: summary.truncated, raw_records: rawRecords,
        }).eq('id', id);
        if (error) fail('crm_sync_runs', error);
      } catch (e) { fail('crm_sync_runs', e); }
    },
  };
}
