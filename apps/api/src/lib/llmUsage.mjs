// What a workspace costs us to serve.
//
// leakTrack ships spend to an external dashboard with no workspace_id, so it can
// answer "what did Root spend this month" and nothing narrower. This writes the
// same call to our own table WITH the workspace on it, which is the difference
// between a company total and a unit cost.
//
// Both run. leakTrack stays for the ops view; this is the billing view.

import { MODEL_PRICING, computeCost, usageTag } from '@useroothq/core';

// The price table and computeCost live in @useroothq/core (llm/usageCost.mjs, GET-957), shared with the
// worker and the model door, which meters most calls itself now. Re-exported for the callers here.
export { computeCost };

/** The output $/1M rate for a model — a simple relative-cost signal for the picker so the
 *  user can see a frontier model costs more usage than a cheap one. 0 = free (e.g. local). */
export function modelOutputRate(modelId) {
  return MODEL_PRICING[modelId]?.out ?? 0;
}

// What a call costs the customer is the usage meter's (apps/api/src/lib/meters.mjs, GET-1446):
// cost_usd x 5, against the level's usage. Every model call recorded here counts except our own
// telemetry (TELEMETRY_FEATURES in @useroothq/core) and a call on the person's own plan (cost 0).
// To make a new AI surface pause when usage runs out: call requireUsage(supabase, workspaceId)
// BEFORE the model runs, and record the call with trackLlmUsage. Nothing else.

/**
 * Record one model call against a workspace. Fire-and-forget: a metering failure
 * must never surface to the user mid-chat, and must never take down the thing it
 * is measuring.
 */
export function trackLlmUsage(supabase, { workspaceId, userId = null, feature, model, usage, requestId = null }) {
  if (!supabase || !workspaceId) return;

  const row = {
    workspace_id:          workspaceId,
    user_id:               userId,
    feature,
    model,
    input_tokens:          usage?.input_tokens ?? 0,
    cache_creation_tokens: usage?.cache_creation_input_tokens ?? 0,
    cache_read_tokens:     usage?.cache_read_input_tokens ?? 0,
    output_tokens:         usage?.output_tokens ?? 0,
    cost_usd:              computeCost(model, usage),
    request_id:            requestId ?? usageTag(),
  };

  supabase
    .from('llm_usage')
    .insert(row)
    .then(({ error }) => {
      if (error) console.warn('[llm_usage] insert failed:', error.message);
    }, () => { /* never block on metering */ });
}
