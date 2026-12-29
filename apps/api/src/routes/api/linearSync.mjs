// /api/linear-sync — Confidence-gated Linear issue close/create recommendations (powered by Jev).
import { Router } from 'express';
import { getSupabaseClient, jevKey } from '@useroothq/core';
import { requestBook, inBook } from '../../lib/visibility.mjs';
import { getLinearClient } from '../../providers/linear.mjs';
import {
  checkLinearStatus,
  closeLinearIssue,
  getLinearSyncPolicy,
  reopenLinearIssue,
  runLinearReconcile,
  setLinearSyncPolicy,
} from '../../lib/linearReconcile.mjs';

export const linearSyncRouter = Router();

const wsFrom = (req) => req.workspaceId || req.query.workspaceId || req.query.workspace_id || req.body?.workspaceId || req.body?.workspace_id;

// GET /api/linear-sync/policy
linearSyncRouter.get('/policy', async (req, res) => {
  const ws = wsFrom(req);
  if (!ws) return res.status(400).json({ error: 'workspace_id_required' });
  try {
    const db = getSupabaseClient();
    const [policy, linear] = await Promise.all([
      getLinearSyncPolicy(db, ws),
      checkLinearStatus(db, ws),
    ]);
    return res.json({
      policy,
      linear,
      jev_configured: Boolean(jevKey()),
    });
  } catch (err) {
    console.error('[GET /api/linear-sync/policy]', err);
    return res.status(500).json({ error: 'policy_load_failed' });
  }
});

// PUT /api/linear-sync/policy
linearSyncRouter.put('/policy', async (req, res) => {
  const ws = wsFrom(req);
  if (!ws) return res.status(400).json({ error: 'workspace_id_required' });
  try {
    const db = getSupabaseClient();
    const policy = await setLinearSyncPolicy(db, ws, req.body ?? {}, req.internalUserId ?? null);
    return res.json({ policy });
  } catch (err) {
    console.error('[PUT /api/linear-sync/policy]', err);
    return res.status(500).json({ error: err?.message || 'policy_save_failed' });
  }
});

// GET /api/linear-sync/proposals — book-scoped pending & historical Linear proposals
linearSyncRouter.get('/proposals', async (req, res) => {
  const ws = wsFrom(req);
  if (!ws) return res.status(400).json({ error: 'workspace_id_required' });
  try {
    const db = getSupabaseClient();
    const book = await requestBook(req, db, ws);
    const [propRes, linear] = await Promise.all([
      db
        .from('linear_issue_proposals')
        .select('*')
        .eq('workspace_id', ws)
        .order('created_at', { ascending: false })
        .limit(60),
      checkLinearStatus(db, ws),
    ]);

    if (propRes.error) {
      if (propRes.error.code === '42P01' || /does not exist/i.test(propRes.error.message || '')) {
        return res.json({ proposals: [], history: [], linear, jev_configured: Boolean(jevKey()), table_ready: false });
      }
      throw propRes.error;
    }

    const visible = (propRes.data ?? []).filter((row) => !row.entity_id || inBook(book, row.entity_id));
    const proposals = visible.filter((r) => r.status === 'pending');
    const history = visible.filter((r) => r.status !== 'pending');
    return res.json({ proposals, history, linear, jev_configured: Boolean(jevKey()), table_ready: true });
  } catch (err) {
    console.error('[GET /api/linear-sync/proposals]', err);
    return res.status(500).json({ error: 'proposals_load_failed' });
  }
});

// POST /api/linear-sync/run — trigger an on-demand EOD check using Jev
linearSyncRouter.post('/run', async (req, res) => {
  const ws = wsFrom(req);
  if (!ws) return res.status(400).json({ error: 'workspace_id_required' });
  try {
    const db = getSupabaseClient();
    const out = await runLinearReconcile(db, ws, { lookbackHours: Number(req.body?.lookbackHours) || 48 });
    return res.json(out);
  } catch (err) {
    console.error('[POST /api/linear-sync/run]', err);
    return res.status(500).json({ error: err?.message || 'reconcile_failed' });
  }
});

// POST /api/linear-sync/proposals/:id/approve
linearSyncRouter.post('/proposals/:id/approve', async (req, res) => {
  const ws = wsFrom(req);
  if (!ws) return res.status(400).json({ error: 'workspace_id_required' });
  try {
    const db = getSupabaseClient();
    const { data: row, error } = await db
      .from('linear_issue_proposals')
      .select('*')
      .eq('id', req.params.id)
      .eq('workspace_id', ws)
      .maybeSingle();
    if (error) throw error;
    if (!row) return res.status(404).json({ error: 'proposal_not_found' });

    if (row.action === 'close' && row.issue_id) {
      const client = await getLinearClient(db, ws);
      await closeLinearIssue(client, {
        issueId: row.issue_id,
        teamId: row.team_id,
        note: `Closed via Root approval (${row.model || 'Jev'} ${Math.round((Number(row.confidence) || 0) * 100)}%). Evidence: "${(row.quote || '').slice(0, 220)}"`,
      });
    }

    const { data: updated, error: upErr } = await db
      .from('linear_issue_proposals')
      .update({
        status: 'approved',
        decided_by: req.internalUserId ?? null,
        decided_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('workspace_id', ws)
      .select('*')
      .single();
    if (upErr) throw upErr;
    return res.json({ proposal: updated });
  } catch (err) {
    console.error('[POST /api/linear-sync/proposals/:id/approve]', err);
    return res.status(500).json({ error: err?.message || 'approve_failed' });
  }
});

// POST /api/linear-sync/proposals/:id/dismiss
linearSyncRouter.post('/proposals/:id/dismiss', async (req, res) => {
  const ws = wsFrom(req);
  if (!ws) return res.status(400).json({ error: 'workspace_id_required' });
  try {
    const db = getSupabaseClient();
    const { data: updated, error } = await db
      .from('linear_issue_proposals')
      .update({
        status: 'dismissed',
        decided_by: req.internalUserId ?? null,
        decided_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', req.params.id)
      .eq('workspace_id', ws)
      .select('*')
      .maybeSingle();
    if (error) throw error;
    if (!updated) return res.status(404).json({ error: 'proposal_not_found' });
    return res.json({ proposal: updated });
  } catch (err) {
    console.error('[POST /api/linear-sync/proposals/:id/dismiss]', err);
    return res.status(500).json({ error: err?.message || 'dismiss_failed' });
  }
});

// POST /api/linear-sync/proposals/:id/reopen — undo an auto-closed or approved close
linearSyncRouter.post('/proposals/:id/reopen', async (req, res) => {
  const ws = wsFrom(req);
  if (!ws) return res.status(400).json({ error: 'workspace_id_required' });
  try {
    const db = getSupabaseClient();
    const { data: row, error } = await db
      .from('linear_issue_proposals')
      .select('*')
      .eq('id', req.params.id)
      .eq('workspace_id', ws)
      .maybeSingle();
    if (error) throw error;
    if (!row) return res.status(404).json({ error: 'proposal_not_found' });

    if (row.issue_id) {
      const client = await getLinearClient(db, ws);
      await reopenLinearIssue(client, {
        issueId: row.issue_id,
        previousStateId: row.previous_state_id,
        teamId: row.team_id,
      });
    }

    const { data: updated, error: upErr } = await db
      .from('linear_issue_proposals')
      .update({
        status: 'reopened',
        decided_by: req.internalUserId ?? null,
        decided_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq('id', row.id)
      .eq('workspace_id', ws)
      .select('*')
      .single();
    if (upErr) throw upErr;
    return res.json({ proposal: updated });
  } catch (err) {
    console.error('[POST /api/linear-sync/proposals/:id/reopen]', err);
    return res.status(500).json({ error: err?.message || 'reopen_failed' });
  }
});
