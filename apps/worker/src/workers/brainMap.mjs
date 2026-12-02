// Intelligence · Map in the worker (GET-1593). Every hour, for every workspace with a Brain: the claims
// read since the last pass are tagged to the Brain files they used or raised, and a changed Brain
// re-maps the last 90 days (core brain/mapTouches.mjs). Then each of our touches gets the buyer's next
// move once its window closes (core brain/resonance.mjs, GET-1594). A quiet workspace costs a few reads.
//
// OFF until the tagging is measured on a hand-checked sample (apps/worker/scripts/brainMapSample.mjs):
// set BRAIN_MAP=on. Nothing reads pillar_touches until resonance (GET-1594) does.
import { gtmBrain } from '@useroothq/core';

export const brainMapOn = () => process.env.BRAIN_MAP === 'on';

/** One pass. -> { workspaces, facts, tagged, settled } */
export async function mapBrains(sb, { map = gtmBrain.mapBrainTouches, fill = gtmBrain.fillTouchOutcomes, now = Date.now(), workspaces = null } = {}) {
  const list = workspaces ?? await sb.from('workspace_context_files').select('workspace_id').eq('path', 'brain/BRAIN.md').limit(20000)
    .then(r => [...new Set((r?.data ?? []).map(x => x.workspace_id))], () => []);
  let facts = 0, tagged = 0, settled = 0;
  for (const ws of list) {
    try { const r = await map(sb, ws, { now }); facts += r.facts ?? 0; tagged += r.tagged ?? 0; }
    catch (err) { console.warn(`[BRAIN_MAP] ${ws}: ${err.message}`); }
    try { const o = await fill(sb, ws, { now }); settled += o.settled ?? 0; }
    catch (err) { console.warn(`[BRAIN_MAP] outcomes ${ws}: ${err.message}`); }
  }
  return { workspaces: list.length, facts, tagged, settled };
}
