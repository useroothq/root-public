// POST /v2/sql — read-only SQL over the workspace's own warehouse views (GET-1616).
//
// Body { query, limit? }. One SELECT over root_sql's views (accounts, people, deals,
// activities, deal_stage_history, sync_runs, facts); limit defaults to 1,000 rows, 5,000 at most. Answers
// { columns, rows, row_count, truncated, ms }. A refused query is a 400 with the reason in plain words.
//
// Who sees what (GET-1645): exactly what the caller sees everywhere else. The book comes from
// requestBook (lib/visibility.mjs), the rule every read in the API uses: an admin or a workspace key
// reads the whole workspace, a member of an open workspace too, a member of a closed one their own
// book; nobody reads someone else's personal records. The database holds the query to that book. Any
// member, any key that may read (read-only keys included); a viewer's session cannot POST.
//
// Audit: the op log row (logV2Op) records who ran it, the query's sha256 and length, how it ended,
// the time and the row count. Never the text, never the rows.
import { Router } from 'express';
import { getSupabaseClient, runReadonlySql, SQL_MAX_LIMIT, ExceptSet } from '@useroothq/core';
import { requestBook as defaultRequestBook, requestViewer } from '../../lib/visibility.mjs';

const STATUS = { sql_rejected: 400, sql_error: 400, sql_timeout: 408, sql_too_large: 413, sql_unavailable: 503 };

/** The scope run_readonly_sql takes, from a request's book (null | Set | ExceptSet). Pure. */
export function sqlScopeFor(req, book) {
  const member = req.viewerScope === 'admin' ? null : requestViewer(req);
  if (book == null) return { member, book: null, hidden: [] };
  if (book instanceof ExceptSet) return { member, book: null, hidden: [...book.hidden] };
  return { member, book: [...book], hidden: [] };
}

export function sqlV2Router({ client = getSupabaseClient, requestBook = defaultRequestBook } = {}) {
  const router = Router();
  router.post('/', async (req, res) => {
    const workspaceId = req.workspaceId;
    if (!workspaceId) return res.status(401).json({ error: 'auth_required' });
    const { query, limit } = req.body ?? {};
    if (typeof query !== 'string' || !query.trim()) {
      return res.status(400).json({ error: 'sql_rejected', detail: 'Send { "query": "select ..." }.' });
    }
    if (limit != null && (!Number.isInteger(limit) || limit < 1 || limit > SQL_MAX_LIMIT)) {
      return res.status(400).json({ error: 'invalid_limit', detail: `limit is a whole number from 1 to ${SQL_MAX_LIMIT}.` });
    }
    try {
      const supabase = client();
      const scope = sqlScopeFor(req, await requestBook(supabase, workspaceId, req));
      const r = await runReadonlySql(supabase, { workspaceId, query, limit, scope });
      req.opLogMeta = {
        sql: {
          query_sha256: r.queryHash, query_length: r.queryLength, ok: r.ok, error: r.ok ? null : r.error,
          sqlstate: r.ok ? null : (r.sqlstate ?? null), ms: r.ms, rows: r.ok ? r.rows.length : 0,
          truncated: r.ok ? r.truncated : false, api_key_id: req.apiKeyId ?? null,
          scope: scope.book ? 'book' : 'workspace', book_size: scope.book ? scope.book.length : null,
        },
      };
      if (!r.ok) {
        return res.status(STATUS[r.error] ?? 400).json({ error: r.error, detail: r.message, ...(r.sqlstate ? { sqlstate: r.sqlstate } : {}) });
      }
      return res.json({ columns: r.columns, rows: r.rows, row_count: r.rows.length, truncated: r.truncated, ms: r.ms });
    } catch (err) {
      // A book we could not read is not an empty one and not the whole workspace: try again.
      if (err?.status === 503 || err?.code === 'access_unavailable') {
        return res.set('Retry-After', '2').status(503).json({ error: 'access_unavailable', detail: 'We could not work out what you can see just now. Try again.' });
      }
      console.error('[POST /v2/sql]', err);
      return res.status(500).json({ error: 'internal_error' });
    }
  });
  return router;
}
