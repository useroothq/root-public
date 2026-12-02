// /api/objections (GET-1383): the live Objections dashboard's data, read from memory every time it opens.
//
// No table of its own: objections are the facts every call and email read files with category
// `objection`, grouped by the Pulse topics their points are tagged under (packages/core
// services/objections.mjs). The reader sees what they may: the facts their book and the Permissions
// settings let them read (viewerScope, the same rule as Pulse) and the open deals they can see.
//
//   GET /api/objections?workspaceId=&since=quarter|month|90d|YYYY-MM-DD
//     -> { period: { from, to }, totals, objections: [{ objection, said, accounts, before, trend, quotes, deals_stuck }] }

import { Router } from 'express';
import { getSupabaseClient, objectionsBoard } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { isWorkspaceMember } from '../../lib/authz.mjs';
import { viewerScope } from './memoryTopics.mjs';
import { listPublicDeals } from '../../lib/publicApi.mjs';

export const objectionsRouter = Router();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SINCE = /^(week|month|quarter|year|\d{1,3}d|\d{4}-\d{2}-\d{2})$/;

/** The period asked for, or a quarter. Pure. */
export const sinceParam = (v) => (SINCE.test(String(v ?? '').trim().toLowerCase()) ? String(v).trim().toLowerCase() : 'quarter');

/** An open deal as the board reads it. Pure. */
export const boardDeal = (d) => ({ id: d.id, name: d.name, account_id: d.company_id ?? null, stage: d.stage ?? null, amount: d.amount ?? null,
  last_activity_at: d.last_activity_at ?? null, health: d.health ?? null });

objectionsRouter.get('/', verifySupabaseAuth, async (req, res) => {
  try {
    const ws = String(req.query.workspaceId ?? '');
    if (!UUID.test(ws)) return res.status(400).json({ error: 'workspaceId_required' });
    const db = getSupabaseClient();
    if (!req.internalUserId || !await isWorkspaceMember(db, ws, req.internalUserId)) return res.status(403).json({ error: 'not_a_member' });
    const scope = await viewerScope({ db, ws }, req);
    const { deals } = await listPublicDeals(db, req, ws, { status: 'open' }).catch((e) => { console.warn('[objections] deals unavailable:', e?.message ?? e); return { deals: [] }; });
    const board = await objectionsBoard(db, ws, {
      since: sinceParam(req.query.since),
      visible: (factId, entityId) => scope.visibleFacts.has(factId) && !scope.hidden.has(entityId),
      deals: (deals ?? []).filter(d => d.status === 'open').map(boardDeal),
      names: scope.names,
    });
    return res.json(board);
  } catch (err) {
    console.error('[GET /api/objections]', err);
    return res.status(500).json({ error: 'load_failed' });
  }
});
