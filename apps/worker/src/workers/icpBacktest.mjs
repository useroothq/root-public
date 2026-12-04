// Nightly ICP backtest (GET-1074): re-score every workspace's closed deals under today's ICP and
// store how well the score separates won from lost, with contact coverage controlled for. The ICP
// page and the ICP file's learned block read the newest run. Read-only on everything else.
import { getSupabaseClient } from '@useroothq/core';
import { runIcpBacktest, saveIcpBacktest, workspacesToBacktest } from '@useroothq/core/features';

let running = false;

export async function runIcpBacktests() {
  if (running) return;
  running = true;
  const supabase = getSupabaseClient();
  try {
    let saved = 0;
    for (const ws of await workspacesToBacktest(supabase)) {
      try {
        const run = await runIcpBacktest(supabase, ws);
        if (!run) continue;
        await saveIcpBacktest(supabase, run);
        saved++;
      } catch (err) {
        console.error('[ICP_BACKTEST]', ws, err.message);
      }
    }
    if (saved) console.log(`[ICP_BACKTEST] ${saved} workspace(s) backtested`);
  } finally {
    running = false;
  }
}
