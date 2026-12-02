import { getSupabaseClient } from '@useroothq/core';
import { activityGate } from './apiActivity.mjs';
import { loadViews, parseViewsQuery, viewsCsv } from '../../lib/viewLogRead.mjs';

// The Logs drawer's Views tab (GET-1220): who opened which record, page or document. Mounted on
// /api/usage/views behind verifySupabaseAuth (?workspaceId=). Owners and admins only, here and
// not only in the app: the log says what every teammate and agent has been reading.

/** The people and keys to filter by: the workspace's members and its keys, by name. */
async function filterOptions(sb, workspaceId) {
  const [{ data: seats }, { data: keys }] = await Promise.all([
    sb.from('workspace_members').select('user_id').eq('workspace_id', workspaceId),
    sb.from('api_keys').select('id, name').eq('workspace_id', workspaceId),
  ]);
  const ids = (seats ?? []).map((s) => s.user_id).filter(Boolean);
  const { data: users } = ids.length ? await sb.from('users').select('id, name, email').in('id', ids) : { data: [] };
  return {
    people: (users ?? []).map((u) => ({ id: u.id, name: u.name || u.email || null })),
    keys: (keys ?? []).map((k) => ({ id: k.id, name: k.name ?? null })),
  };
}

/**
 * GET /api/usage/views?actor=user:<id>|key:<id>&target=<id>&surface=app|api|mcp|agent&before=&limit=
 *   → { views, next_before, people?, keys? } (people and keys on the first page)
 * &format=csv → the same rows (up to 5,000) as a CSV download.
 */
export function makeViewsHandler({ getClient = getSupabaseClient, hiddenIds = null } = {}) {
  return async (req, res) => {
    const gate = activityGate(req);
    if (gate) return res.status(gate.status).json(gate.body);
    const parsed = parseViewsQuery(req.query ?? {});
    if (parsed.error) return res.status(400).json({ error: parsed.error });
    try {
      const sb = getClient();
      const viewerUserId = req.internalUserId ?? req.memberUserId ?? null;
      const out = await loadViews(sb, {
        workspaceId: req.workspaceId, viewerUserId, ...parsed,
        hiddenIds: hiddenIds ? await hiddenIds(req) : null,
      });
      if (parsed.csv) {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="views.csv"');
        return res.send(viewsCsv(out.views));
      }
      const first = !parsed.before?.at;
      const options = first ? await filterOptions(sb, req.workspaceId).catch(() => ({ people: [], keys: [] })) : {};
      return res.json({ ...out, ...options });
    } catch (err) {
      if (err?.code === 'access_unavailable') return res.status(503).json({ error: 'access_unavailable' });
      console.error('[GET /api/usage/views]', err?.message || err);
      return res.status(500).json({ error: 'internal_error' });
    }
  };
}

export const viewsHandler = makeViewsHandler();
