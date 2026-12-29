// /api/routines — the agent's half of Tasks.
//
// CRUD over scheduled work, plus "run it now" (which is how you find out whether a
// prompt is any good without waiting until Monday).

import { canSeeRoutine } from '../../lib/routineVisibility.mjs';
import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { verifySupabaseAuth } from '../../middleware/supabaseAuth.mjs';
import { nextRunAt, describeTrigger } from '../../lib/routineSchedule.mjs';
import { runRoutine, tickRoutines } from '../../lib/routineRunner.mjs';
import { dispatchCallEndedTeamWorkflows } from '../../lib/teamWorkflowRun.mjs';
import { isWorkspaceMember, canWrite } from '../../lib/authz.mjs';
import { isBoxJob, boxJobAccess, boxJobRefusal } from '../../lib/retiredBoxJobs.mjs';


const FREQUENCIES = ['daily', 'weekly', 'monthly', 'quarterly'];

// The routine every workspace gets. Meeting prep is the thing an agent with your
// whole GTM record can do that a calendar reminder can't, so it ships on rather
// than sitting behind an empty state waiting to be discovered.
const DEFAULT_ROUTINE = {
  name: 'Meeting brief',
  prompt: 'Brief me on this meeting. Who am I talking to, what have we said to each other before, '
        + 'what changed since we last spoke, and what should I open with? Be specific and cite where you got each fact.',
  trigger_kind: 'before_meeting',
  offset_minutes: 60,
};

/** Shape a row for the client: add the human trigger line and the run summary. */
function present(r, runs = []) {
  const mine = runs.filter(x => x.routine_id === r.id);
  const last = mine[0] ?? null;
  // Strip private/secret workflow fields (webhook URLs, email recipients, memory notes) from the
  // legacy /api/routines list so viewers and teammates never read them here (GET-1944).
  const { channels: _channels, memory_md: _memoryMd, ...safe } = r;
  return {
    ...safe,
    trigger_label: describeTrigger(r),
    unseen: mine.filter(x => x.status === 'ok' && !x.seen_at).length,
    last_run: last ? { id: last.id, status: last.status, thread_id: last.thread_id, started_at: last.started_at, error: last.error } : null,
  };
}

/** A retired RevBox job (GET-1763) is nobody's to change, run or see: 404. Null for an ordinary routine. */
const boxJobEditRefusal = (routine) => (isBoxJob(routine) ? { status: 404, body: { error: 'not_found' } } : null);

/** The /api/routines router; `auth` and `run` are injectable for tests. */
export function makeRoutinesRouter({ auth = verifySupabaseAuth, run = runRoutine } = {}) {
const routinesRouter = Router();

// ── List ────────────────────────────────────────────────────────────────────
routinesRouter.get('/', auth, async (req, res) => {
  try {
    const workspaceId = req.query.workspaceId;
    if (!workspaceId) return res.status(400).json({ error: 'workspaceId_required' });
    const supabase = getSupabaseClient();

    let { data: routines } = await supabase
      .from('agent_routines').select('*')
      .eq('workspace_id', workspaceId)
      .order('created_at', { ascending: true });

    // Seed the default on first look, so a new workspace's first meeting gets
    // briefed without anyone having configured anything.
    if (!routines?.length) {
      const { data: seeded } = await supabase.from('agent_routines').insert({
        ...DEFAULT_ROUTINE,
        workspace_id: workspaceId,
        user_id: req.internalUserId ?? null,
        timezone: req.query.tz || 'UTC',
      }).select('*');
      routines = seeded ?? [];
    }

    const { data: runs } = await supabase
      .from('agent_routine_runs')
      .select('id, routine_id, status, thread_id, started_at, seen_at, error')
      .eq('workspace_id', workspaceId)
      .order('started_at', { ascending: false })
      .limit(200);

    // A retired RevBox job (GET-1763) is not listed.
    const access = await boxJobAccess(supabase, workspaceId, req.internalUserId ?? null);
    const visible = (routines ?? []).filter(r => !access.has(r.id) && canSeeRoutine(r, { userId: req.internalUserId ?? null }));
    return res.json({ routines: visible.map(r => present(r, runs ?? [])) });
  } catch (err) {
    console.error('[GET /api/routines]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ── Create ──────────────────────────────────────────────────────────────────
routinesRouter.post('/', auth, async (req, res) => {
  try {
    const { workspaceId, name, prompt, trigger_kind, frequency, at_time,
            day_of_week, day_of_month, offset_minutes, timezone } = req.body ?? {};
    if (!workspaceId || !name?.trim() || !prompt?.trim()) {
      return res.status(400).json({ error: 'name_and_prompt_required' });
    }
    if (!['clock', 'before_meeting'].includes(trigger_kind)) {
      return res.status(400).json({ error: 'invalid_trigger_kind' });
    }
    if (trigger_kind === 'clock' && !FREQUENCIES.includes(frequency)) {
      return res.status(400).json({ error: 'invalid_frequency' });
    }

    const row = {
      workspace_id: workspaceId,
      user_id: req.internalUserId ?? null,
      name: name.trim(),
      prompt: prompt.trim(),
      trigger_kind,
      timezone: timezone || 'UTC',
      ...(trigger_kind === 'clock'
        ? {
            frequency,
            at_time: at_time || '09:00',
            day_of_week: frequency === 'weekly' ? (day_of_week ?? 1) : null,
            day_of_month: (frequency === 'monthly' || frequency === 'quarterly') ? (day_of_month ?? 1) : null,
          }
        : { offset_minutes: offset_minutes ?? 60 }),
    };

    const supabase = getSupabaseClient();
    // Compute the first slot up front, so the list can say when it next runs the
    // moment it's created rather than after the first tick.
    if (trigger_kind === 'clock') row.next_run_at = nextRunAt(row)?.toISOString() ?? null;

    const { data, error } = await supabase.from('agent_routines').insert(row).select('*').single();
    if (error) throw error;
    return res.status(201).json(present(data));
  } catch (err) {
    console.error('[POST /api/routines]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ── Update (rename, re-prompt, re-schedule, pause) ──────────────────────────
routinesRouter.patch('/:id', auth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const patch = {};
    for (const k of ['name', 'prompt', 'enabled', 'trigger_kind', 'frequency', 'at_time',
                     'day_of_week', 'day_of_month', 'offset_minutes', 'timezone']) {
      if (req.body?.[k] !== undefined) patch[k] = req.body[k];
    }
    patch.updated_at = new Date().toISOString();

    const { data: current } = await supabase
      .from('agent_routines').select('*').eq('id', req.params.id).single();
    if (!current) return res.status(404).json({ error: 'not_found' });
    if (!(await canWrite(supabase, current.workspace_id, req.internalUserId)) || !canSeeRoutine(current, { userId: req.internalUserId ?? null })) {
      return res.status(404).json({ error: 'not_found' });
    }
    const boxNo = boxJobEditRefusal(current);
    if (boxNo) return res.status(boxNo.status).json(boxNo.body);

    // Changing the KIND of trigger has to clear the other kind's fields.
    //
    // The row carries a CHECK that a clock routine holds a frequency and no offset,
    // and a meeting routine the reverse. Switching "every Monday" to "before every
    // meeting" while leaving the frequency behind violates it, and the save fails —
    // so the edit has to take the old shape away, not just add the new one.
    const kind = patch.trigger_kind ?? current.trigger_kind;
    if (kind === 'clock') {
      patch.offset_minutes = null;
      patch.frequency    = patch.frequency ?? current.frequency ?? 'weekly';
      patch.at_time      = patch.at_time   ?? current.at_time   ?? '09:00';
      // Weekly wants a weekday, monthly and quarterly want a day of the month, and
      // neither wants the other's — a leftover value would outlive the schedule.
      patch.day_of_week  = patch.frequency === 'weekly'
        ? (patch.day_of_week ?? current.day_of_week ?? 1) : null;
      patch.day_of_month = (patch.frequency === 'monthly' || patch.frequency === 'quarterly')
        ? (patch.day_of_month ?? current.day_of_month ?? 1) : null;
    } else {
      patch.frequency      = null;
      patch.day_of_week    = null;
      patch.day_of_month   = null;
      patch.next_run_at    = null;   // meeting runs come from the calendar, not a slot
      patch.offset_minutes = patch.offset_minutes ?? current.offset_minutes ?? 60;
    }

    // Any change to the schedule invalidates the stored slot — recompute it, or a
    // routine moved from 07:00 to 09:00 keeps firing at 07:00 until its next run.
    const merged = { ...current, ...patch };
    if (merged.trigger_kind === 'clock') {
      merged.next_run_at = nextRunAt(merged)?.toISOString() ?? null;
      patch.next_run_at = merged.next_run_at;
    }

    const { data, error } = await supabase
      .from('agent_routines').update(patch).eq('id', req.params.id).eq('workspace_id', current.workspace_id).select('*').single();
    if (error) throw error;
    return res.json(present(data));
  } catch (err) {
    console.error('[PATCH /api/routines/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

routinesRouter.delete('/:id', auth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { data: current } = await supabase.from('agent_routines').select('*').eq('id', req.params.id).single();
    if (!current) return res.status(404).json({ error: 'not_found' });
    if (!(await canWrite(supabase, current.workspace_id, req.internalUserId)) || !canSeeRoutine(current, { userId: req.internalUserId ?? null })) {
      return res.status(404).json({ error: 'not_found' });
    }
    const boxNo = boxJobEditRefusal(current);
    if (boxNo) return res.status(boxNo.status).json(boxNo.body);
    const { error } = await supabase.from('agent_routines').delete().eq('id', req.params.id).eq('workspace_id', current.workspace_id);
    if (error) throw error;
    return res.status(204).end();
  } catch (err) {
    console.error('[DELETE /api/routines/:id]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// ── Run now ─────────────────────────────────────────────────────────────────
// A manual run is its own occurrence (stamped with the moment you asked), so it
// never collides with — or suppresses — the scheduled one.
routinesRouter.post('/:id/run', auth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { data: routine } = await supabase
      .from('agent_routines').select('*').eq('id', req.params.id).single();
    if (!routine) return res.status(404).json({ error: 'not_found' });
    if (!(await canWrite(supabase, routine.workspace_id, req.internalUserId)) || !canSeeRoutine(routine, { userId: req.internalUserId ?? null })) {
      return res.status(404).json({ error: 'not_found' });
    }
    // A retired RevBox job never runs (GET-1763).
    const boxNo = boxJobEditRefusal(routine);
    if (boxNo) return res.status(boxNo.status).json(boxNo.body);

    const out = await run(routine, { dedupeKey: `manual|${new Date().toISOString()}` });
    return res.json(out);
  } catch (err) {
    console.error('[POST /api/routines/:id/run]', err);
    return res.status(500).json({ error: 'run_failed', detail: String(err.message ?? err) });
  }
});

// Mark a run's thread as read — clears the badge on Tasks.
routinesRouter.post('/runs/:runId/seen', auth, async (req, res) => {
  try {
    const supabase = getSupabaseClient();
    const { data: row } = await supabase.from('agent_routine_runs').select('workspace_id, routine_id').eq('id', req.params.runId).single();
    if (!row) return res.status(404).json({ error: 'not_found' });
    if (!(await isWorkspaceMember(supabase, row.workspace_id, req.internalUserId))) {
      return res.status(404).json({ error: 'not_found' });
    }
    // A retired RevBox job's run is nobody's (GET-1763).
    const no = await boxJobRefusal(supabase, row.workspace_id, req.internalUserId ?? null, row.routine_id);
    if (no) return res.status(no.status).json(no.body);
    await supabase.from('agent_routine_runs')
      .update({ seen_at: new Date().toISOString() }).eq('id', req.params.runId).eq('workspace_id', row.workspace_id);
    return res.status(204).end();
  } catch (err) {
    console.error('[POST /api/routines/runs/:runId/seen]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

return routinesRouter;
}
export const routinesRouter = makeRoutinesRouter();

// ── The scheduler tick ──────────────────────────────────────────────────────
//
// Driven by the worker's cron. Shared-secret auth: this runs the agent, so it must not be
// reachable by anyone who happens to find the URL.
//
// It lives on its own router mounted at /internal/routines, NOT under /api/routines, and that is
// the whole point of this file's shape. /api/* is mounted behind verifySupabaseAuth, which only
// understands a user token — so when this handler sat there, the middleware rejected the worker
// before its own secret check ever ran. The log read `routines tick: tick failed: 401` every five
// minutes and the scheduler had never once fired in production: no clock routines, no meeting
// briefs, since the day it shipped (GET-331).
//
// The two sibling ticks the worker drives, /internal/motion and /internal/personal-sync, were
// always mounted this way and always worked. This is now the third of three.
export const routinesInternalRouter = Router();

routinesInternalRouter.use((req, res, next) => {
  const secret = process.env.WORKER_SECRET;
  if (!secret) return res.status(404).json({ error: 'not_found' });          // feature off
  if (req.get('x-worker-secret') !== secret) return res.status(403).json({ error: 'forbidden' });
  next();
});

// POST /internal/routines/tick — run every routine that is due, across all workspaces.
routinesInternalRouter.post('/tick', async (_req, res) => {
  try {
    const results = await tickRoutines({});
    return res.json(results);
  } catch (err) {
    console.error('[POST /internal/routines/tick]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

// POST /internal/routines/call-ended — asynchronously dispatch matching live operational workflows on a finished call (GET-1942).
const CALL_ENDED_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
routinesInternalRouter.post('/call-ended', (req, res) => {
  const { workspaceId, call } = req.body ?? {};
  if (!CALL_ENDED_UUID_RE.test(String(workspaceId ?? '')) || !call?.meetingId) {
    return res.status(400).json({ error: 'workspaceId_and_call_required' });
  }
  void dispatchCallEndedTeamWorkflows(getSupabaseClient(), String(workspaceId), call)
    .catch((err) => console.error('[POST /internal/routines/call-ended]', err?.message ?? err));
  return res.status(202).json({ accepted: true });
});
