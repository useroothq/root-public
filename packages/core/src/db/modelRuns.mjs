// The workspace's model runs, for Settings → Inference → Logs (GET-1752). Finished runs are rows in
// model_runs (written by the door's run sink and by a runner's answer); runs still waiting or running
// are read live from own_model_calls, the queue a person's runner answers. Never the prompt or answer.

/** How long finished runs are kept. */
export const MODEL_RUNS_KEEP_DAYS = 30;
/** A call waiting this long for a runner to take it is stuck. */
export const STUCK_WAITING_MS = 5 * 60_000;
const LIST_MAX = 200;

/** Write one finished run. */
export async function recordModelRun(db, row) {
  const { error } = await db.from('model_runs').insert(row);
  if (error) throw error;
}

/** What a run was for, in words: 'ai:call_scoring' → 'call scoring'. Pure. */
export function runPurpose(feature) {
  return String(feature ?? '').replace(/^(ai|brain):/, '').replace(/[_-]+/g, ' ').trim() || 'model call';
}

/** Where a runner call runs: the door's Codex calls on Codex, else the runner's own agent. Pure. */
function runnerOf(call, runners) {
  const own = runners.filter((r) => r.user_id === call.owner_user_id);
  const pick = String(call.feature).startsWith('ai:') ? (own.find((r) => r.agent === 'codex') ?? own[0]) : own[0];
  return pick ?? null;
}

/**
 * A call in the runner queue as the Logs tab shows it: waiting (no runner has it), running (leased),
 * failed; stuck when it has waited past STUCK_WAITING_MS or its lease ran out. Pure.
 */
export function liveRun(call, runners, nowMs) {
  const r = runnerOf(call, runners);
  const created = Date.parse(call.created_at);
  const leaseOver = call.status === 'leased' && call.leased_until && Date.parse(call.leased_until) < nowMs;
  const status = call.status === 'leased' ? 'running' : call.status === 'pending' ? 'waiting' : call.status;
  const open = status === 'waiting' || status === 'running';
  return {
    id: `call:${call.id}`, feature: call.feature, purpose: runPurpose(call.feature),
    ran_on: r?.agent === 'claude' ? 'claude' : r?.agent === 'codex' ? 'codex' : 'runner',
    runner_host: r?.host ?? null, model: call.model ?? null, status,
    stuck: open && (leaseOver || (status === 'waiting' && nowMs - created > STUCK_WAITING_MS)),
    error: call.error ?? null, started_at: call.created_at, finished_at: null,
    duration_ms: open ? Math.max(0, nowMs - created) : null,
  };
}

/** A finished run row as the Logs tab shows it. Pure. */
export function finishedRun(row) {
  return {
    id: `run:${row.id}`, feature: row.feature, purpose: runPurpose(row.feature), ran_on: row.ran_on,
    runner_host: row.runner_host ?? null, model: row.model ?? null, status: row.status, stuck: false,
    error: row.error ?? null, started_at: row.started_at, finished_at: row.finished_at, duration_ms: row.duration_ms ?? null,
  };
}

/**
 * The workspace's runs, newest first: the runner queue (waiting, running, failed) and then the
 * finished runs. Drops finished runs past MODEL_RUNS_KEEP_DAYS on the way.
 */
export async function listModelRuns(db, workspaceId, { now = Date.now, limit = LIST_MAX } = {}) {
  const nowMs = now();
  const cutoff = new Date(nowMs - MODEL_RUNS_KEEP_DAYS * 86_400_000).toISOString();
  await db.from('model_runs').delete().eq('workspace_id', workspaceId).lt('finished_at', cutoff).then(() => null, () => null);
  const [{ data: calls }, { data: runners }, { data: done, error }] = await Promise.all([
    db.from('own_model_calls').select('id, owner_user_id, feature, status, model, error, created_at, leased_until')
      .eq('workspace_id', workspaceId).in('status', ['pending', 'leased', 'failed'])
      .order('created_at', { ascending: false }).limit(limit),
    db.from('own_model_runners').select('user_id, host, agent, last_seen_at').eq('workspace_id', workspaceId)
      .order('last_seen_at', { ascending: false }).limit(50),
    db.from('model_runs').select('id, feature, ran_on, runner_host, model, status, error, started_at, finished_at, duration_ms')
      .eq('workspace_id', workspaceId).order('finished_at', { ascending: false }).limit(limit),
  ]);
  const live = (calls ?? []).map((c) => liveRun(c, runners ?? [], nowMs));
  // A database before the migration has no model_runs: the queue alone.
  const finished = error ? [] : (done ?? []).map(finishedRun);
  const at = (r) => Date.parse(r.finished_at ?? r.started_at);
  const runs = [...live.filter((r) => r.status !== 'failed'), ...[...live.filter((r) => r.status === 'failed'), ...finished].sort((a, b) => at(b) - at(a))];
  return {
    runs: runs.slice(0, limit),
    waiting: live.filter((r) => r.status === 'waiting').length,
    running: live.filter((r) => r.status === 'running').length,
    stuck: live.filter((r) => r.stuck).length,
  };
}

/**
 * How the workspace's conversations stand with reading (GET-1752): read, waiting, failed. Counts only.
 * `sinceIso`: only calls and threads from then on (the history window), so an old backlog nobody
 * will read does not count as waiting.
 */
export async function readingQueueCounts(db, workspaceId, { sinceIso = null } = {}) {
  const count = (status) => {
    let q = db.from('conversations').select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId).eq('read_status', status);
    if (sinceIso) q = q.gte('occurred_at', sinceIso);
    return q.then((r) => r.count ?? 0, () => 0);
  };
  const [read, waiting, failed] = await Promise.all([count('read'), count('unread'), count('failed')]);
  return { read, waiting, failed };
}
