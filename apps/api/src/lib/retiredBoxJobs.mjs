// RevBox jobs are retired (GET-1302 took RevBoxes out of the app, GET-1763 took out their code). A box
// job is an agent_routines row with a revbox_id; the rows stay in the database, and
// '@useroothq/core/features' (retiredBoxJobs.mjs) stops any run of one before it does anything. This
// keeps them out of sight: the automation routes neither list nor open one, nobody sees or acts on
// their runs, and Usage folds their credits into one line. /api/routines and the Slack
// approval buttons use it directly; /api/automations, /v2/workflows and /v2/approvals reach it through
// public lib/routineAccess.mjs (retiredBoxJobsRule below). Drop it once no row has a revbox_id.
import { getSupabaseClient } from '@useroothq/core';
import { isRetiredBoxJob } from '@useroothq/core/features';

/** Is this row a RevBox job? Pure. */
export const isBoxJob = isRetiredBoxJob;
/** The error a query gets before the RevBox migration: no revbox_id column, so no box jobs. */
export const missingBoxColumn = (e) => ['42703', 'PGRST204'].includes(e?.code) && /revbox_id/.test(e?.message ?? '');
/** The line Usage shows for the box jobs' credits: no names, no counts. */
export const RETIRED_BOX_JOBS = 'Retired RevBox jobs';

/**
 * The box jobs on this workspace, each mapped to null (nobody's to see): Map routineId -> null. A
 * routine not in the map is an ordinary automation. `routineIds` narrows it to some routines.
 */
export async function boxJobAccess(supabase, workspaceId, _userId, { routineIds = null } = {}) {
  let q = supabase.from('agent_routines').select('id, revbox_id').eq('workspace_id', workspaceId).not('revbox_id', 'is', null);
  if (routineIds) q = q.in('id', routineIds);
  const { data: jobs, error } = await q;
  if (error) { if (missingBoxColumn(error)) return new Map(); throw error; }
  return new Map((jobs ?? []).map(j => [j.id, null]));
}

/** One routine, checked: null for an ordinary routine, else a 404 refusal { status, body }. */
export async function boxJobRefusal(supabase, workspaceId, userId, routineId) {
  if (!routineId) return null;
  const access = await boxJobAccess(supabase, workspaceId, userId, { routineIds: [routineId] });
  return access.has(routineId) ? { status: 404, body: { error: 'not_found' } } : null;
}

/** The /:runId check (an Express param handler): 404 for a box job's run, next() for any other. */
export const boxRunGuard = (userOf) => async (req, res, next, runId) => {
  try {
    const sb = getSupabaseClient();
    const { data: run, error } = await sb.from('agent_routine_runs').select('routine_id')
      .eq('id', runId).eq('workspace_id', req.workspaceId).maybeSingle();
    if (error && error.code !== '22P02') throw error;
    if (!run?.routine_id) return next();
    const no = await boxJobRefusal(sb, req.workspaceId, userOf(req), run.routine_id);
    if (no) return res.status(no.status).json(no.body);
    return next();
  } catch (err) {
    console.error('[box run check]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
};

/** Usage per automation with the box jobs folded into one line: credits summed, no name, id or run count. Pure. */
export function foldBoxJobs(rows, access) {
  const hidden = new Set(access.keys());
  if (!hidden.size) return rows;
  const folded = rows.filter(r => hidden.has(r.routine_id));
  if (!folded.length) return rows;
  const shown = rows.filter(r => !hidden.has(r.routine_id));
  const line = { routine_id: null, name: RETIRED_BOX_JOBS, runs: null, credits: folded.reduce((n, r) => n + (Number(r.credits) || 0), 0), private: true };
  return [...shown, line].sort((a, b) => b.credits - a.credits);
}

/** The rule public lib/routineAccess.mjs asks (GET-910). Registered at boot by src/index.mjs. */
export const retiredBoxJobsRule = {
  isOwned: isBoxJob,
  columnMissing: missingBoxColumn,
  excludeOwned: (q) => q.is('revbox_id', null),
  async ownsRoutine(supabase, workspaceId, id) {
    const { data, error } = await supabase.from('agent_routines').select('revbox_id')
      .eq('id', id).eq('workspace_id', workspaceId).maybeSingle();
    // No revbox_id column yet: there are no box jobs. A malformed id: the route answers as before.
    if (error && !missingBoxColumn(error) && error.code !== '22P02') throw error;
    return isBoxJob(data);
  },
  access: boxJobAccess,
  runGuard: boxRunGuard,
  fold: foldBoxJobs,
};
