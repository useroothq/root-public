// The GTM Brain's update loop in the worker (GET-1400, PR 3). Once a day, for every workspace that has
// a brain: shared buyer evidence from calls and emails, and closed deals with their win/loss reasons
// (GET-1414), become suggested updates (core brain/learn.mjs, learnDeals.mjs). Nothing is written to
// the brain itself; people accept or dismiss on Home or in the GTM Brain. The ICP part runs here too:
// the learned ICP model is core's (services/icpModel.mjs), the same one the API reads on demand.
import { gtmBrain } from '@useroothq/core';

// Borderline matches (is this new objection one the brain has?) go to the judge on the workspace's AI
// source (GET-1429). A runner that does not answer in two minutes makes the rest of the run go without it.
gtmBrain.configureBrainMatch({ judge: (db, ws, actor) => gtmBrain.brainJudge(db, ws, { userId: actor?.userId ?? null, waitMs: 120_000 }) });

/** Workspaces with a brain: a brain/BRAIN.md (GET-1410), or, before their first read moved them in, a live item. */
async function brainWorkspaces(sb, limit = 500) {
  const files = await sb.from('workspace_context_files').select('workspace_id').eq('path', 'brain/BRAIN.md').limit(20000).then(r => (r?.error ? [] : r?.data ?? []), () => []);
  const items = await sb.from('brain_items').select('workspace_id').eq('status', 'live').limit(20000).then(r => (r?.error ? [] : r?.data ?? []), () => []);
  return [...new Set([...files, ...items].map(r => r.workspace_id))].slice(0, limit);
}

/** One pass. -> { workspaces, proposed } */
export async function learnBrains(sb, { learn = gtmBrain.learnFromMemory, touches = gtmBrain.learnFromTouches, now = Date.now() } = {}) {
  let proposed = 0;
  const list = await brainWorkspaces(sb);
  for (const ws of list) {
    try { const r = await learn(sb, ws, { now }); proposed += r.proposed ?? 0; }
    catch (err) { console.warn(`[BRAIN_LEARN] ${ws}: ${err.message}`); }
    // Adherence × resonance (GET-1595): proven and not-landing pillars, lines worth promoting. Nothing to do
    // until Intelligence · Map has settled touches (BRAIN_MAP=on).
    try { const r = await touches(sb, ws, { now }); proposed += r.proposed ?? 0; }
    catch (err) { console.warn(`[BRAIN_LEARN] touches ${ws}: ${err.message}`); }
  }
  return { workspaces: list.length, proposed };
}
