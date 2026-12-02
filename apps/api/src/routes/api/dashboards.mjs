import { Router } from 'express';
import { getSupabaseClient, listDashboards, getDashboard, createDashboard, updateDashboard, DASHBOARD_RUNTIME } from '@useroothq/core';
import { canWrite } from '../../lib/authz.mjs';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Mounted behind session auth at /api/dashboards and API-key auth at /v2/dashboards.
// These are shared company resources; no member may supply another workspace or author id.
// Every plan has dashboards and reports, as many as it needs (GET-1445: one plan at levels).


export function dashboardsRouter({keyMode = false, db = getSupabaseClient, writer = canWrite} = {}) {
  const router = Router();
  router.use((req,res,next) => {
    if (!req.workspaceId) return res.status(400).json({error:'workspaceId_required'});
    res.setHeader('Cache-Control','no-store');
    next();
  });
  const wrap = fn => async (req,res) => {
    try { await fn(req,res,db()); }
    catch (e) {
      if (e.code === '42P01' || e.code === 'PGRST205') return res.status(503).json({error:'dashboards_not_set_up',message:'Apply the dashboards database migration first.'});
      if (e.status) return res.status(e.status).json({error:e.message});
      console.error('[dashboards]',e.message);
      return res.status(500).json({error:'dashboard_request_failed'});
    }
  };
  router.get('/runtime', (_req,res) => res.json(DASHBOARD_RUNTIME));
  // A private dashboard is its maker's alone (GET-1253): the person behind the session or key.
  const viewer = req => ({userId: req.noContent ? null : req.memberUserId ?? null});
  router.get('/',wrap(async (req,res,db) => {
    const all = await listDashboards(db,req.workspaceId,viewer(req));
    return res.json({dashboards: all});
  }));
  router.get('/:id',wrap(async (req,res,db) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({error:'not_found'});
    const dashboard = await getDashboard(db,req.workspaceId,req.params.id,viewer(req));
    return dashboard ? res.json({dashboard}) : res.status(404).json({error:'not_found'});
  }));
  const writeAccess = wrap(async (req,res,db) => {
    // Creation/editing is deliberately external-only; the app has no mutation routes.
    if (!keyMode || req.keyCapability === 'read_only' || req.noContent || !req.memberUserId || !await writer(db,req.workspaceId,req.memberUserId)) {
      return res.status(403).json({error:'write_access_required'});
    }
    if (req.method === 'POST') {
      return res.status(201).json({dashboard:await createDashboard(db,req.workspaceId,req.memberUserId,req.body)});
    }
    if (!UUID.test(req.params.id)) return res.status(404).json({error:'not_found'});
    return res.json({dashboard:await updateDashboard(db,req.workspaceId,req.params.id,req.body,{userId:req.memberUserId})});
  });
  // POST /:id/visibility { visibility } (GET-1253): the one change the app makes. Only the maker, with
  // write access, switches a dashboard between private and workspace; its content stays agent-written.
  router.post('/:id/visibility',wrap(async (req,res,db) => {
    if (!UUID.test(req.params.id)) return res.status(404).json({error:'not_found'});
    if (req.keyCapability === 'read_only' || req.noContent || !req.memberUserId || !await writer(db,req.workspaceId,req.memberUserId)) return res.status(403).json({error:'write_access_required'});
    const current = await getDashboard(db,req.workspaceId,req.params.id,viewer(req));
    if (!current) return res.status(404).json({error:'not_found'});
    if (current.created_by !== req.memberUserId) return res.status(403).json({error:'only_its_maker_changes_who_sees_it'});
    if (!['private','workspace'].includes(req.body?.visibility)) return res.status(400).json({error:'invalid_visibility'});
    return res.json({dashboard:await updateDashboard(db,req.workspaceId,req.params.id,{visibility:req.body.visibility,version:current.version},{userId:req.memberUserId})});
  }));
  router.post('/',writeAccess);
  router.patch('/:id',writeAccess);
  return router;
}
