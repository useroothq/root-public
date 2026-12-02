// /api/data-model (GET-1617): what the Data model page reads beside /api/fields. A person's session;
// any member of the workspace reads it. Open source and on every plan, like the fields it sits next to.
//
//   GET /synced?workspaceId=   the synced tables: one per CRM object type the sync keeps in the
//                              warehouse, and each provider's last finished sync
//     → { tables: [{ provider, object_type, rows, fields, keys, last_fetched_at }],
//         runs: { [provider]: { status, started_at, finished_at } } }
//   GET /synced/:provider/:objectType/rows?workspaceId=&limit=&offset=&q=&sort=&dir=
//                              one page of a synced table's rows (50 by default, at most 200)
//     → { provider, object_type, rows: [{ id, properties, updated_at, archived }], total, keys,
//         limit, offset, sort, dir }
//     `sort` is accepted only when it is a key the table's newest rows carry (else newest first),
//     `q` matches a few name-like properties. Message bodies and summaries (BODY_KEYS) are never
//     returned: not as a column, not as a value.
//
// Read-only: the sync is the only writer of these tables. The query is packages/core's
// listSyncedTables, which reads as no tables while the warehouse migration is not applied.

import { Router } from 'express';
import { getSupabaseClient, listSyncedTables, listSyncedRows } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember } from '../../lib/authz.mjs';

export function dataModelRouter({
  db = getSupabaseClient, auth = verifySupabaseAuth, member = isWorkspaceMember, list = listSyncedTables, rows = listSyncedRows,
} = {}) {
  const router = Router();
  // Every route: a workspace id, and a member of that workspace asking.
  const read = (route, handler) => [auth, async (req, res) => {
    try {
      const workspaceId = req.query.workspaceId;
      if (typeof workspaceId !== 'string' || !workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
      if (!req.internalUserId || !await member(db(), workspaceId, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
      res.json(await handler(req, workspaceId));
    } catch (err) {
      console.error(`[${route}]`, err?.message ?? err);
      if (!res.headersSent) res.status(500).json({ error: 'internal_error' });
    }
  }];
  const text = (v) => (typeof v === 'string' ? v : undefined);
  router.get('/synced', ...read('GET /api/data-model/synced', (_req, ws) => list(db(), ws)));
  router.get('/synced/:provider/:objectType/rows', ...read('GET /api/data-model/synced/rows', (req, ws) =>
    rows(db(), ws, req.params.provider, req.params.objectType, {
      limit: text(req.query.limit), offset: text(req.query.offset), q: text(req.query.q),
      sort: text(req.query.sort), dir: req.query.dir === 'asc' ? 'asc' : 'desc',
    })));
  return router;
}
