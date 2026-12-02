// SQL access (GET-1616): run one read-only SELECT over a workspace's own warehouse views.
//
// Two gates, each enough on its own: the parser allowlist (sql/validate.ts) refuses anything that is
// not one SELECT over the six views with plain built-in functions, and the database function
// run_readonly_sql (supabase/migrations/2026_11_28_sql_access.sql) runs what passes as a role that
// can read only those views, scoped to this workspace, and rolls back whatever it did.
//
// Until that migration is applied, every call answers sql_unavailable and nothing else changes.
import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import { validateReadonlySql } from '../sql/validate.js';

export const SQL_DEFAULT_LIMIT = 1000;
export const SQL_MAX_LIMIT = 5000;
/** How long the API waits. The database stops a query on its own statement timeout. */
export const SQL_WAIT_MS = 15_000;

export type SqlErrorCode = 'sql_rejected' | 'sql_error' | 'sql_timeout' | 'sql_too_large' | 'sql_unavailable';

interface SqlRunBase {
  /** sha256 of the query text as sent, for the audit trail. The text itself is not kept. */
  queryHash: string;
  queryLength: number;
  ms: number;
}
export type SqlRun =
  | (SqlRunBase & { ok: true; columns: string[]; rows: unknown[][]; truncated: boolean })
  | (SqlRunBase & { ok: false; error: SqlErrorCode; message: string; sqlstate?: string });

/** What a database answer's sqlstate means for the caller. */
function codeFor(sqlstate: string): SqlErrorCode {
  if (sqlstate === '57014') return 'sql_timeout';
  if (sqlstate === 'NSQ09') return 'sql_unavailable';
  if (sqlstate === 'NSQ03' || sqlstate === '54000') return 'sql_too_large';
  if (sqlstate === 'NSQ02' || sqlstate === '42501') return 'sql_rejected';
  return 'sql_error';
}

const MISSING = new Set(['PGRST202', '42883']);

/**
 * Who the query reads as (GET-1645). The book is worked out by the caller with the same rule every
 * other read uses (the API's requestBook); the database holds the query to it and decides nothing.
 *   member  the person it reads for, or null for an admin or a workspace key (audit only)
 *   book    the entity ids they may see, or null for the whole workspace
 *   hidden  ids kept out even of a whole-workspace read: someone else's personal records
 */
export interface SqlScope {
  member?: string | null;
  book?: Iterable<string> | null;
  hidden?: Iterable<string> | null;
}

export async function runReadonlySql(
  supabase: SupabaseClient,
  { workspaceId, query, limit, scope }: { workspaceId: string; query: unknown; limit?: number | null; scope?: SqlScope },
): Promise<SqlRun> {
  const started = Date.now();
  const text = typeof query === 'string' ? query : '';
  const base = () => ({
    queryHash: createHash('sha256').update(text).digest('hex'),
    queryLength: text.length,
    ms: Date.now() - started,
  });
  const fail = (error: SqlErrorCode, message: string, sqlstate?: string): SqlRun =>
    ({ ok: false, error, message, ...(sqlstate ? { sqlstate } : {}), ...base() });

  if (!workspaceId) return fail('sql_rejected', 'No workspace to read.');
  const checked = await validateReadonlySql(query);
  if (!checked.ok) return fail('sql_rejected', checked.reason);

  const rowLimit = Math.min(Math.max(Math.trunc(Number(limit ?? SQL_DEFAULT_LIMIT)) || SQL_DEFAULT_LIMIT, 1), SQL_MAX_LIMIT);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), SQL_WAIT_MS);
  let data: unknown;
  let error: { code?: string; message?: string } | null = null;
  try {
    let call: any = supabase.rpc('run_readonly_sql', {
      ws: workspaceId, query: checked.statement, row_limit: rowLimit,
      member: scope?.member ?? null,
      book: scope?.book == null ? null : [...scope.book],
      hidden: scope?.hidden == null ? [] : [...scope.hidden],
    });
    if (typeof call?.abortSignal === 'function') call = call.abortSignal(abort.signal);
    ({ data, error } = await call);
  } catch (e) {
    if (abort.signal.aborted) return fail('sql_timeout', 'The query ran past the time limit and was stopped.');
    console.warn('[sql] run failed:', (e as Error)?.message);
    return fail('sql_error', 'The query could not run. Try again.');
  } finally {
    clearTimeout(timer);
  }
  if (error) {
    if (abort.signal.aborted) return fail('sql_timeout', 'The query ran past the time limit and was stopped.');
    if (MISSING.has(String(error.code))) return fail('sql_unavailable', 'SQL access is not set up on this database yet.');
    // A PostgREST or connection error, not the query's own: say so without passing internals on.
    console.warn('[sql] run failed:', error.code, error.message);
    return fail('sql_error', 'The query could not run. Try again.');
  }

  const out: any = typeof data === 'string' ? JSON.parse(data) : data;
  if (out?.error) {
    const sqlstate = String(out.error.sqlstate ?? '');
    return fail(codeFor(sqlstate), String(out.error.message ?? 'The query failed.'), sqlstate || undefined);
  }
  return {
    ok: true,
    columns: Array.isArray(out?.columns) ? out.columns.map(String) : [],
    rows: Array.isArray(out?.rows) ? out.rows : [],
    truncated: out?.truncated === true,
    ...base(),
  };
}
