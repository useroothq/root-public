// Settings → AI subscription (GET-1294): who pays for reading, each person's runner, and what waits.
//
//   GET    /api/reading?workspaceId=          { reading, runners, unread, last_read_at, is_admin }
//   PUT    /api/reading                       { mode, fallback_after_hours }   admins only. Own plan
//                                             needs a runner seen first, so nothing goes unread unseen.
//   DELETE /api/reading/runners/:id           remove one of your own runners (an online one uninstalls itself, GET-1356)
//   PUT    /api/reading/me                    { off } reading on your plan off or on (GET-1356)
//   PUT    /api/reading/workflows             { ai_source: 'own_plan' | 'credits' }   admins only (GET-1374):
//                                             who pays for workflow AI steps. Own plan is the default.
//   PUT    /api/reading/ai                    { ai_runs_on: 'ours' | 'codex' | 'claude' }   admins only (GET-1740): all of the
//                                             workspace's AI on a Codex runner. Codex needs a Codex runner seen first.
import { Router } from 'express';
import { getSupabaseClient, readingOf, READING_MODES, workflowAiSource, AI_SOURCES, aiRunsOnOf, instanceAiRunsOn, AI_RUNS_ON, listModelRuns, readingQueueCounts } from '@useroothq/core';
import { readingStatus, removeRunner, setReadingOff } from '../../lib/runner.mjs';

export const readingRouter = Router();

const isAdmin = (req) => req.workspaceRole === 'owner' || req.workspaceRole === 'admin';

readingRouter.get('/', async (req, res, next) => {
  try {
    const supabase = getSupabaseClient();
    const [status, aiSource, ws] = await Promise.all([
      readingStatus(supabase, req.workspaceId, req.internalUserId),
      workflowAiSource(supabase, req.workspaceId),
      // Before the migration there is no column: ours.
      supabase.from('workspaces').select('ai_runs_on').eq('id', req.workspaceId).maybeSingle().then(r => r, () => ({ data: null })),
    ]);
        // Set for the whole instance in root.env (no model key): on, and not the workspace's to turn off.
    const instance = instanceAiRunsOn() === 'codex';
    res.json({ ...status, workflow_ai_source: aiSource, ai_runs_on: instance ? 'codex' : aiRunsOnOf(ws?.data?.ai_runs_on), ai_runs_on_instance: instance, is_admin: isAdmin(req) });
  } catch (err) { next(err); }
});

// Settings → Inference → Logs (GET-1752): every model run, newest first, and how reading stands.
// Never a prompt or an answer: what it was for, where it ran, how it went, how long.
readingRouter.get('/logs', async (req, res, next) => {
  try {
    const supabase = getSupabaseClient();
    const [runs, conversations] = await Promise.all([
      listModelRuns(supabase, req.workspaceId),
      readingQueueCounts(supabase, req.workspaceId),
    ]);
    res.json({ ...runs, conversations });
  } catch (err) { next(err); }
});

readingRouter.put('/', async (req, res, next) => {
  try {
    if (!isAdmin(req)) return res.status(403).json({ error: 'admin_required' });
    const mode = req.body?.mode;
    if (!READING_MODES.includes(mode)) return res.status(400).json({ error: 'invalid_mode' });
    const h = req.body?.fallback_after_hours;
    const reading = readingOf({ mode, fallback_after_hours: h == null ? null : Number(h) });
    if (h != null && reading.fallback_after_hours == null) return res.status(400).json({ error: 'invalid_fallback' });
    const supabase = getSupabaseClient();
    if (mode === 'own_plan') {
      const { data: seen } = await supabase.from('own_model_runners').select('id').eq('workspace_id', req.workspaceId).limit(1);
      if (!seen?.length) return res.status(409).json({ error: 'no_runner', message: 'Connect a runner first.' });
    }
    const { error } = await supabase.from('workspaces').update({ reading }).eq('id', req.workspaceId);
    if (error) throw error;
    res.json({ reading });
  } catch (err) { next(err); }
});

readingRouter.delete('/runners/:id', async (req, res, next) => {
  try {
    const done = await removeRunner(getSupabaseClient(), req.workspaceId, req.internalUserId, req.params.id);
    if (!done) return res.status(404).json({ error: 'not_found' });
    res.json({ ok: true, [done]: true });
  } catch (err) { next(err); }
});

readingRouter.put('/workflows', async (req, res, next) => {
  try {
    if (!isAdmin(req)) return res.status(403).json({ error: 'admin_required' });
    const source = req.body?.ai_source;
    if (!AI_SOURCES.includes(source)) return res.status(400).json({ error: 'invalid_ai_source' });
    const { error } = await getSupabaseClient().from('workspaces').update({ workflow_ai_source: source }).eq('id', req.workspaceId);
    if (error) throw error;
    res.json({ workflow_ai_source: source });
  } catch (err) { next(err); }
});

readingRouter.put('/ai', async (req, res, next) => {
  try {
    if (!isAdmin(req)) return res.status(403).json({ error: 'admin_required' });
    const to = req.body?.ai_runs_on;
    if (!AI_RUNS_ON.includes(to)) return res.status(400).json({ error: 'invalid_ai_runs_on' });
    if (instanceAiRunsOn() === 'codex') return res.status(409).json({ error: 'set_by_instance', message: 'This server runs all AI on Codex (ROOT_AI_RUNS_ON in root.env).' });
    const supabase = getSupabaseClient();
    if (to !== 'ours') {
      const { data: seen } = await supabase.from('own_model_runners').select('id').eq('workspace_id', req.workspaceId).eq('agent', to).limit(1);
      if (!seen?.length) return res.status(409).json({ error: `no_${to}_runner`, message: `Connect a ${to === 'claude' ? 'Claude' : 'Codex'} runner first.` });
    }
    const { error } = await supabase.from('workspaces').update({ ai_runs_on: to }).eq('id', req.workspaceId);
    if (error) throw error;
    res.json({ ai_runs_on: to });
  } catch (err) { next(err); }
});

readingRouter.put('/me', async (req, res, next) => {
  try {
    if (typeof req.body?.off !== 'boolean') return res.status(400).json({ error: 'invalid_off' });
    await setReadingOff(getSupabaseClient(), req.workspaceId, req.internalUserId, req.body.off);
    res.json({ ok: true, reading_off: req.body.off });
  } catch (err) { next(err); }
});
