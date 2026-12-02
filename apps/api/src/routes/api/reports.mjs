// /api/reports — the person's own Intelligence report (GET-1199), for the app.
//
//   GET  /api/reports/latest?workspaceId=[&job=]   the report of their latest finished backfill (or
//                                                  that job's), built now if it was never built
//   GET  /api/reports/:id?workspaceId=             one report
//   POST /api/reports/seen { workspaceId, job_id } opened: the top bar's Backfill done goes away
//
// Private: every read is for req.internalUserId only. An admin does not see another person's report,
// because it is made from that person's own inbox.
import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { ensureReport, getReport, markReportSeen, REPORT_VERSION } from '../../lib/intelligenceReport.mjs';

export const reportsRouter = Router();

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const view = (r) => ({ id: r.id, job_id: r.job_id, created_at: r.created_at, written_by: r.written_by, seen_at: r.seen_at ?? null, report: r.data });

function guarded(handler) {
  return async (req, res) => {
    try {
      if (!req.workspaceId || !req.internalUserId) return res.status(400).json({ error: 'workspaceId_required' });
      return await handler(req, res, getSupabaseClient());
    } catch (err) {
      console.error(`[${req.method} /api/reports${req.path}]`, err);
      return res.status(500).json({ error: 'internal_error' });
    }
  };
}

reportsRouter.get('/latest', guarded(async (req, res, supabase) => {
  const job = UUID.test(String(req.query.job ?? '')) ? String(req.query.job) : null;
  const r = await ensureReport(supabase, req.workspaceId, req.internalUserId, { jobId: job });
  if (!r) return res.status(404).json({ error: 'not_found' });
  return res.json(view(r));
}));

reportsRouter.get('/:id', guarded(async (req, res, supabase) => {
  if (!UUID.test(req.params.id)) return res.status(404).json({ error: 'not_found' });
  let r = await getReport(supabase, req.workspaceId, req.internalUserId, req.params.id);
  if (!r) return res.status(404).json({ error: 'not_found' });
  // Written before the report's wording changed: built again in the current shape.
  if (r.data?.version !== REPORT_VERSION) r = (await ensureReport(supabase, req.workspaceId, req.internalUserId, { jobId: r.job_id })) ?? r;
  return res.json(view(r));
}));

reportsRouter.post('/seen', guarded(async (req, res, supabase) => {
  const job = UUID.test(String(req.body?.job_id ?? '')) ? String(req.body.job_id) : null;
  return res.json({ ok: await markReportSeen(supabase, req.workspaceId, req.internalUserId, job) });
}));
