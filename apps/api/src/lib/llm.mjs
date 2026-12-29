// The API's handle on the model door. The door itself lives in @useroothq/core
// (src/llm/modelDoor.mjs) so the API and the worker share one implementation — GET-242.
//
// Importing this module registers the API's instrumented Anthropic client (useleak tracks spend
// per `feature`) for `claude-*` models. Every single-turn API model call imports from here.
// Tool-using agent loops are different: they run through lib/model.mjs, which speaks each
// provider's tool protocol.

import Anthropic from 'useleak';
import { registerAnthropicClient, registerUsageSink, registerRunSink, recordModelRun, registerWorkspaceRouter, codexRouter, claudeClientOptions, getSupabaseClient } from '@useroothq/core';

// Claude goes through OpenRouter when OPENROUTER_API_KEY is set, else Anthropic direct (GET-885).
const claude = claudeClientOptions();
registerAnthropicClient(new Anthropic(claude?.options ?? { apiKey: process.env.ANTHROPIC_API_KEY }), { provider: claude?.provider ?? null });

// The door writes each call it meters to llm_usage (GET-957). The client is read per call, so a
// process without Supabase configured (a script, a test) just records nothing.
registerUsageSink(async (rows) => {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  const { error } = await getSupabaseClient().from('llm_usage').insert(rows);
  if (error) throw error;
});

// Each model run is written to the workspace's run log (GET-1752), the same way.
registerRunSink(async (row) => {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) return;
  await recordModelRun(getSupabaseClient(), row);
});

export {
  createMessage, messageText, parseJsonArray, ModelUnavailableError,
  ingestionModel, ingestionFallbackModel, fallbackModel,
  pipelineModel, pipelineFallbackModel, writingModel, writingFallbackModel, tierModels,
  modelEndpoint, modelRoute, modelSetupStatus,
} from '@useroothq/core';

// A workspace that runs all its AI on Codex (GET-1740): the door sends its calls to the Codex runner.
// Built on first use, so importing this file never needs the database.
let codex = null;
// No database client (a test, a box without Supabase settings): nothing to look up, our models.
registerWorkspaceRouter((workspaceId) => {
  try { codex ??= codexRouter(getSupabaseClient()); } catch { return null; }
  return codex(workspaceId);
});
