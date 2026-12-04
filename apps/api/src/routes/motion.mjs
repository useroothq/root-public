// Internal worker→api endpoint for the revenue-motion engine tick.
//
// The engine runs agent turns (streamAgentTurn), which live in the api process, so the
// worker can't tick it directly — it calls this. Mounted unauthenticated at
// /internal/motion (like /internal/ops-emails) and guarded by WORKER_SECRET, the same
// secret the worker already uses for the routines tick.

import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { tickMotion, startPlay, getPlay, listAccountRuns, listActiveRuns } from '../lib/motion.mjs';
import { verifySupabaseAuth } from '../middleware/supabaseAuth.mjs';
import { isWorkspaceMember, canWrite } from '../lib/authz.mjs';

export const motionInternalRouter = Router();

// ─── Authed surface (Studio: launch a play, see what's running) ─────────────
export const motionRouter = Router();

// POST /api/motion/plays { entityId, play } — put an account on autopilot.
motionRouter.post('/plays', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.query.workspaceId || req.body?.workspaceId;
    const { entityId, play } = req.body || {};
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (!entityId) return res.status(400).json({ error: 'entityId required' });
    if (!getPlay(play)) return res.status(400).json({ error: 'unknown_play' });
    if (!(await canWrite(supabase, workspaceId, req.internalUserId))) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const out = await startPlay(supabase, {
      workspaceId, playKey: play, entityId, userId: req.internalUserId ?? null, trigger: { via: 'studio' },
    });
    return out.error ? res.status(400).json(out) : res.json(out);
  } catch (err) {
    console.error('[POST /api/motion/plays]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// GET /api/motion/runs?workspaceId=[&entityId=] — one account's runs, or all live ones.
motionRouter.get('/runs', verifySupabaseAuth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId required' });
    if (!(await isWorkspaceMember(supabase, workspaceId, req.internalUserId))) {
      return res.status(403).json({ error: 'forbidden' });
    }
    const runs = req.query.entityId
      ? await listAccountRuns(supabase, workspaceId, req.query.entityId)
      : await listActiveRuns(supabase, workspaceId);
    return res.json({ runs });
  } catch (err) {
    console.error('[GET /api/motion/runs]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

motionInternalRouter.use((req, res, next) => {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return res.status(404).json({ error: 'not_found' });          // feature off
  if (req.get('x-worker-secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  next();
});

// POST /internal/motion/tick — advance every live run one pass.
motionInternalRouter.post('/tick', async (_req, res) => {
  try {
    const r = await tickMotion();
    return res.json(r);
  } catch (err) {
    console.error('[POST /internal/motion/tick]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
