// The top bar's Reading button (GET-1752): how the workspace's calls and threads in the history window
// stand with reading (read, waiting, failed), and whether a runner is what they wait on (the workspace
// reads on people's own plans, or runs all its AI on Codex). Counted at most every 20 seconds per
// workspace: the checklist that carries it is polled every few seconds.
import { readingQueueCounts, loadReading, aiRunsOnOf, instanceAiRunsOn } from '@useroothq/core';
import { historyDaysOf } from './runner.mjs';

const CACHE_MS = 20_000;
const cache = new Map();   // workspaceId -> { at, value }

/** { read, waiting, failed, on_runner }. Never throws: null when it can't tell. */
export async function readingQueueFor(supabase, workspaceId, { now = Date.now } = {}) {
  const hit = cache.get(workspaceId);
  if (hit && now() - hit.at < CACHE_MS) return hit.value;
  try {
    const days = await historyDaysOf(supabase, workspaceId).catch(() => 90);
    const sinceIso = new Date(now() - days * 86_400_000).toISOString();
    const [counts, { reading }, ws] = await Promise.all([
      readingQueueCounts(supabase, workspaceId, { sinceIso }),
      loadReading(supabase, workspaceId),
      // Before the GET-1740 migration there is no column: ours.
      supabase.from('workspaces').select('ai_runs_on').eq('id', workspaceId).maybeSingle().then((r) => r, () => ({ data: null })),
    ]);
    const onCodex = instanceAiRunsOn() === 'codex' || aiRunsOnOf(ws?.data?.ai_runs_on) === 'codex';
    const value = { ...counts, on_runner: onCodex || reading.mode === 'own_plan' };
    cache.set(workspaceId, { at: now(), value });
    return value;
  } catch {
    return null;
  }
}
