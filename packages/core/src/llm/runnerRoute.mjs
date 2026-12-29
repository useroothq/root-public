// All of a workspace's AI on its Codex subscription (GET-1740), or its Claude one (GET-1862).
//
// A workspace with workspaces.ai_runs_on = 'codex' has every model call the door makes for it
// answered by a Codex runner in that workspace: the call is queued in own_model_calls (the queue
// reading and workflows already use), the person's `root runner` leases it, asks Codex, and posts
// the answer back. The door waits for it here. There is never a fallback to our models: no Codex
// runner, or no answer in time, is a failure the caller sees.
//
// The door stays database-free: each app registers codexRouter(db) at boot (registerWorkspaceRouter).

import { runnerRequest } from '../services/workflowOwnPlan.mjs';

export const AI_RUNS_ON = ['ours', 'codex', 'claude'];
/** The settings that send the workspace's calls to a runner, and the agent that runner must run. */
export const RUNNER_AGENTS = ['codex', 'claude'];
export const agentName = (agent) => (agent === 'claude' ? 'Claude' : 'Codex');
/** How long a call waits for the runner. A first Codex call can take a while to start. */
export const RUNNER_CALL_WAIT_MS = Number(process.env.RUNNER_CALL_WAIT_MS) || 180_000;
const ROUTE_TTL_MS = 30_000;
const LOOK_EVERY_MS = 1_000;

/**
 * The whole instance on Codex (GET-1740): ROOT_AI_RUNS_ON=codex in root.env, written by the installer
 * when the operator gave no model key. Then every workspace runs on Codex whatever it stored, since
 * there is no other model to run on.
 */
export function instanceAiRunsOn(env = process.env) {
  return aiRunsOnOf(String(env.ROOT_AI_RUNS_ON ?? '').trim().toLowerCase());
}

/** The stored setting, whatever was stored. Pure. */
export function aiRunsOnOf(raw) {
  return AI_RUNS_ON.includes(raw) ? raw : 'ours';
}

export class RunnerUnavailableError extends Error {
  constructor(message) { super(message); this.name = 'RunnerUnavailableError'; this.code = 'runner_unavailable'; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The router the door asks: (workspaceId) -> null (our models) | ask(request) -> { text, model, usage }.
 * Looks the workspace up at most every 30 seconds.
 */
export function codexRouter(db, { now = Date.now, wait = sleep, waitMs = RUNNER_CALL_WAIT_MS, lookEveryMs = LOOK_EVERY_MS, ttlMs = ROUTE_TTL_MS, instance = instanceAiRunsOn() } = {}) {
  const cache = new Map();   // workspaceId -> { at, owner: string | null | undefined }  (undefined: ours)

  async function ownerFor(workspaceId) {
    const hit = cache.get(workspaceId);
    if (hit && now() - hit.at < ttlMs) return hit.owner;
    let owner;   // undefined: runs on ours
    let runners = null;
    let agent = null;
    const instanceForced = RUNNER_AGENTS.includes(instance);
    const { data: ws, error } = instanceForced ? { data: null, error: null }
      : await db.from('workspaces').select('ai_runs_on').eq('id', workspaceId).maybeSingle()
        .then((r) => r, (err) => ({ data: null, error: err }));
    // A database before the migration has no column: ours, as always.
    agent = instanceForced ? instance : (!error ? aiRunsOnOf(ws?.ai_runs_on) : 'ours');
    if (RUNNER_AGENTS.includes(agent)) {
      ({ data: runners } = await db.from('own_model_runners').select('user_id, host, last_seen_at')
        .eq('workspace_id', workspaceId).eq('agent', agent).order('last_seen_at', { ascending: false }).limit(1));
      owner = runners?.[0]?.user_id ?? null;
    }
    cache.set(workspaceId, { at: now(), owner, agent, host: runners?.[0]?.host ?? null });
    return owner;
  }

  return async function route(workspaceId) {
    if (!workspaceId) return null;
    const owner = await ownerFor(workspaceId);
    if (owner === undefined) return null;
    // Which machine answers, for the run log (GET-1752).
    const agent = cache.get(workspaceId)?.agent ?? 'codex';
    const name = agentName(agent);
    ask.runner = { agent, host: cache.get(workspaceId)?.host ?? null };
    return ask;
    async function ask({ feature, system, messages, max_tokens, temperature }) {
      if (!owner) throw new RunnerUnavailableError(`This workspace runs its AI on ${name}, and no ${name} runner is connected. Connect one in Settings → Inference.`);
      const { data: call, error } = await db.from('own_model_calls').insert({
        job_id: null, workspace_id: workspaceId, owner_user_id: owner, feature: `ai:${feature || 'call'}`,
        request: runnerRequest({ feature: feature || 'call', system, messages, max_tokens, temperature }),
      }).select('id').single();
      if (error || !call?.id) throw new RunnerUnavailableError(`Couldn't queue the call for ${name}: ${error?.message ?? 'no id'}`);
      const started = now();
      try {
        for (;;) {
          const { data: row } = await db.from('own_model_calls').select('status, answer, model, usage, error').eq('id', call.id).maybeSingle();
          if (row?.status === 'done') return { text: row.answer ?? '', model: row.model ?? agent, usage: row.usage ?? null };
          if (row?.status === 'failed') throw new RunnerUnavailableError(`${name} couldn't answer: ${row.error ?? 'no answer'}`);
          if (!row) throw new RunnerUnavailableError(`The call for ${name} was dropped.`);
          if (now() - started > waitMs) throw new RunnerUnavailableError(`No answer from ${name} in ${Math.round(waitMs / 1000)} seconds. Is the runner running?`);
          await wait(lookEveryMs);
        }
      } finally {
        // The prompt holds other people's words: its row goes as soon as it is answered or given up on.
        await db.from('own_model_calls').delete().eq('id', call.id).then(() => null, () => null);
      }
    }
  };
}
