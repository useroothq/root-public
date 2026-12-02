import { Router } from 'express';
import { getSupabaseClient } from '@useroothq/core';
import { OWN_MODELS, answerOwnCall } from '../../lib/ownBackfill.mjs';
import { runnerOf, runnerPoll, removeRunnerByHost } from '../../lib/runner.mjs';
import { ownPlanAccess } from './ownBackfill.mjs';
import { mcpResourceUrl } from '../../lib/oauth.mjs';

export const runnerRouter = Router();

/** Root's read-only tools for the runner (GET-1375): the hosted MCP with ?toolset=read, and the tools' names. */
export function runnerMcp(base = mcpResourceUrl()) {
  return { url: `${base}${base.includes('?') ? '&' : '?'}toolset=read`, tools: ['search', 'context', 'find', 'conversations', 'sql', 'metrics', 'whoami'] };
}

// /v2/runner — what `root runner` talks to (GET-1293). A member key, like `root backfill`'s.
//
//   POST /v2/runner/poll        { agent, host, version?, limited_until?, answered?, limit? }
//                               heartbeat; picks up a paused backfill, starts the live read, and
//                               returns { calls, models, reading, needs_backfill }
//   POST /v2/runner/calls/:id   { answer, model, usage } or { error }
//   DELETE /v2/runner           { host }   `runner uninstall`: this machine stops reading (GET-1307)
//   wait_ms on /poll (GET-1307): hold the poll open up to 50s until a call is there

runnerRouter.use(ownPlanAccess);

runnerRouter.post('/poll', async (req, res, next) => {
  try {
    const runner = runnerOf(req.body);
    if (!runner) return res.status(400).json({ error: 'invalid_runner', message: 'agent (claude or codex) and host are required.' });
    // limit 0: a check-in only (`root runner install` testing its key), it takes no calls.
    const limit = req.body?.limit === 0 ? 0 : (Number(req.body?.limit) || undefined);
    const out = await runnerPoll(getSupabaseClient(), req.workspaceId, req.memberUserId, runner, { limit, waitMs: req.body?.wait_ms });
    // Where a workflow call that looks things up reaches Root (GET-1375): the hosted MCP, read-only
    // tools only. The runner signs in with its own key.
    res.json({ ...out, models: OWN_MODELS, mcp: runnerMcp() });
  } catch (err) { next(err); }
});

runnerRouter.post('/calls/:id', async (req, res, next) => {
  try {
    const taken = await answerOwnCall(getSupabaseClient(), req.workspaceId, req.memberUserId, req.params.id, req.body ?? {});
    res.json({ taken });
  } catch (err) { next(err); }
});

runnerRouter.delete('/', async (req, res, next) => {
  try {
    const removed = await removeRunnerByHost(getSupabaseClient(), req.workspaceId, req.memberUserId, req.body?.host);
    res.json({ removed });
  } catch (err) { next(err); }
});
