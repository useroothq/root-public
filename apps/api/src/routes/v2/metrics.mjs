import { Router } from 'express';
import { getSupabaseClient, metricCatalog, loadMetricSettings, hasBrainFile, metricsBrainTemplate, METRICS_BRAIN_PATH, TARGETS_BRAIN_PATH, targetsBrainTemplate, CAPACITY_BRAIN_PATH, capacityBrainTemplate } from '@useroothq/core';

export const metricsV2Router = Router();

// GET /v2/metrics/definitions — the semantic layer (GET-1660): every number Root reports, what it
// means in THIS workspace (its brain/METRICS.md settings filled in), and where each is served.
//
// An agent reads this before it explains a number, so "win rate" means the same thing in its answer
// as on every screen. No numbers here, only meanings: the numbers come from the reports
// (/v2/report/:kind), each of which counts through the same registry.
//
// `settings_file` says whether the workspace has written its own Metrics file. When it has not, the
// defaults apply and `template` is the file to propose into the Brain (brain { action: "propose" })
// if the team wants to change one; an admin accepts it like any other brain file.

/** The definitions read, transport-free so it can be tested without a database. */
export async function readDefinitions(db, workspaceId, { load = loadMetricSettings } = {}) {
  const settings = await load(db, workspaceId);
  const exists = await hasBrainFile(db, workspaceId, METRICS_BRAIN_PATH);
  // The period targets and sales capacity roster (GET-1930), the same way: the file, or its template.
  const targets = await hasBrainFile(db, workspaceId, TARGETS_BRAIN_PATH);
  const capacity = await hasBrainFile(db, workspaceId, CAPACITY_BRAIN_PATH);
  return {
    settings,
    settings_file: { path: METRICS_BRAIN_PATH, exists, ...(exists ? {} : { template: metricsBrainTemplate() }) },
    targets_file: { path: TARGETS_BRAIN_PATH, exists: targets, ...(targets ? {} : { template: targetsBrainTemplate() }) },
    capacity_file: { path: CAPACITY_BRAIN_PATH, exists: capacity, ...(capacity ? {} : { template: capacityBrainTemplate() }) },
    metrics: metricCatalog(settings),
  };
}

metricsV2Router.get('/definitions', async (req, res) => {
  try {
    return res.json(await readDefinitions(getSupabaseClient(), req.workspaceId));
  } catch (err) {
    console.error('[GET /v2/metrics/definitions]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});
