// In-app workflows on the Team plan (GET-1438): the models a workflow can run on, and what a run
// may cost. The ONE place this list lives: the API serves it to the app (GET /api/team-workflows/models)
// and the runtime reads the OpenRouter id and the price from here.
//
// Open-source models on OpenRouter, paid by us and charged to the workspace as usage. No
// bring-your-own-key. Ids, context windows and prices were checked against the live OpenRouter
// catalogue (https://openrouter.ai/api/v1/models) on 2026-11-19, not written from memory. Prices
// are USD per million tokens and are only the fallback: when OpenRouter reports what a call cost
// (usage.cost), that number wins.

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const OPENROUTER_KEY_ENV = 'OPENROUTER_API_KEY';
export const OPENAI_BASE_URL = 'https://api.openai.com/v1';
export const OPENAI_KEY_ENV = 'OPENAI_API_KEY';

export const TEAM_WORKFLOW_MODELS = Object.freeze([
  Object.freeze({ id: 'gpt-6.1-tera',      label: 'GPT-6.1 Tera',      vendor: 'OpenAI',      logo: 'openai',   provider: 'openai',     apiModelId: 'gpt-6.1-tera',                 openrouterId: 'openai/gpt-6.1-tera',         baseURL: OPENAI_BASE_URL,     apiKeyEnv: OPENAI_KEY_ENV,     context: 400000,  inPerMTok: 1.0,  outPerMTok: 4.0 }),
  Object.freeze({ id: 'gpt-6.1-sol',       label: 'GPT-6.1 Sol',       vendor: 'OpenAI',      logo: 'openai',   provider: 'openai',     apiModelId: 'gpt-6.1-sol',                  openrouterId: 'openai/gpt-6.1-sol',          baseURL: OPENAI_BASE_URL,     apiKeyEnv: OPENAI_KEY_ENV,     context: 400000,  inPerMTok: 1.0,  outPerMTok: 4.0 }),
  Object.freeze({ id: 'gpt-6-luna',        label: 'GPT-6 Luna',        vendor: 'OpenAI',      logo: 'openai',   provider: 'openai',     apiModelId: 'gpt-6-luna',                   openrouterId: 'openai/gpt-6-luna',           baseURL: OPENAI_BASE_URL,     apiKeyEnv: OPENAI_KEY_ENV,     context: 400000,  inPerMTok: 0.10, outPerMTok: 0.50 }),
  Object.freeze({ id: 'gpt-6.3-astra',     label: 'GPT-6.3 Astra',     vendor: 'OpenAI',      logo: 'openai',   provider: 'openai',     apiModelId: 'gpt-6.3-astra',                openrouterId: 'openai/gpt-6.3-astra',        baseURL: OPENAI_BASE_URL,     apiKeyEnv: OPENAI_KEY_ENV,     context: 400000,  inPerMTok: 2.50, outPerMTok: 10.0 }),
  Object.freeze({ id: 'kimi-k2.6',         label: 'Kimi K2.6',         vendor: 'Moonshot AI', logo: 'moonshot', provider: 'openrouter', apiModelId: 'moonshotai/kimi-k2.6',         openrouterId: 'moonshotai/kimi-k2.6',        baseURL: OPENROUTER_BASE_URL, apiKeyEnv: OPENROUTER_KEY_ENV, context: 262144,  inPerMTok: 0.65, outPerMTok: 3.41 }),
  Object.freeze({ id: 'deepseek-v4-pro',   label: 'DeepSeek V4 Pro',   vendor: 'DeepSeek',    logo: 'deepseek', provider: 'openrouter', apiModelId: 'deepseek/deepseek-v4-pro',     openrouterId: 'deepseek/deepseek-v4-pro',    baseURL: OPENROUTER_BASE_URL, apiKeyEnv: OPENROUTER_KEY_ENV, context: 1048576, inPerMTok: 0.9,  outPerMTok: 1.5 }),
  Object.freeze({ id: 'qwen3.7-plus',      label: 'Qwen3.7 Plus',      vendor: 'Alibaba',     logo: 'qwen',     provider: 'openrouter', apiModelId: 'qwen/qwen3.7-plus',            openrouterId: 'qwen/qwen3.7-plus',           baseURL: OPENROUTER_BASE_URL, apiKeyEnv: OPENROUTER_KEY_ENV, context: 1000000, inPerMTok: 0.32, outPerMTok: 1.28 }),
  Object.freeze({ id: 'glm-5.2',           label: 'GLM 5.2',           vendor: 'Z.ai',        logo: 'zai',      provider: 'openrouter', apiModelId: 'z-ai/glm-5.2',                 openrouterId: 'z-ai/glm-5.2',                baseURL: OPENROUTER_BASE_URL, apiKeyEnv: OPENROUTER_KEY_ENV, context: 1048576, inPerMTok: 0.62, outPerMTok: 2.42 }),
  Object.freeze({ id: 'llama-4-maverick',  label: 'Llama 4 Maverick',  vendor: 'Meta',        logo: 'meta',     provider: 'openrouter', apiModelId: 'meta-llama/llama-4-maverick',  openrouterId: 'meta-llama/llama-4-maverick', baseURL: OPENROUTER_BASE_URL, apiKeyEnv: OPENROUTER_KEY_ENV, context: 524288,  inPerMTok: 0.35, outPerMTok: 1.0 }),
]);

export const DEFAULT_TEAM_WORKFLOW_MODEL = 'gpt-6.1-tera';
export const DEFAULT_OPENAI_WORKFLOW_MODEL = 'gpt-6.1-tera';

const BY_ID = new Map(TEAM_WORKFLOW_MODELS.map((m) => [m.id, m]));

/** Pick a default workflow model based on which provider key is configured on this server (GET-1944). Pure. */
export function defaultTeamWorkflowModel(env = process.env) {
  if (env?.[OPENAI_KEY_ENV] && !env?.[OPENROUTER_KEY_ENV]) return DEFAULT_OPENAI_WORKFLOW_MODEL;
  return DEFAULT_TEAM_WORKFLOW_MODEL;
}

/** The model for a stored key; an unknown or empty key falls back to the default. Pure. */
export function teamWorkflowModel(id) {
  return BY_ID.get(String(id ?? '').trim()) ?? BY_ID.get(DEFAULT_TEAM_WORKFLOW_MODEL);
}

/** True when a given workflow model has its provider API key configured. Pure. */
export const isModelConfigured = (model, env = process.env) => Boolean(model?.apiKeyEnv && env?.[model.apiKeyEnv]);

/**
 * Resolve a runnable workflow model given the requested model id and server env (GET-1944).
 * Never silently switches model vendors: uses the model's direct provider when configured, or routes
 * OpenAI models via their same openrouterId when only OPENROUTER_API_KEY is set. Returns null when
 * no route is configured for the requested model so the run refuses cleanly.
 */
export function resolveRunnableModel(requestedId, env = process.env) {
  const wanted = teamWorkflowModel(requestedId);
  if (isModelConfigured(wanted, env)) return wanted;
  if (wanted.provider === 'openai' && wanted.openrouterId && env?.[OPENROUTER_KEY_ENV]) {
    return Object.freeze({
      ...wanted,
      provider: 'openrouter',
      apiModelId: wanted.openrouterId,
      baseURL: OPENROUTER_BASE_URL,
      apiKeyEnv: OPENROUTER_KEY_ENV,
    });
  }
  return null;
}

/** Is this a key the picker offers? Pure. */
export const isTeamWorkflowModel = (id) => BY_ID.has(String(id ?? '').trim());

/** What the app's picker needs. No prices: the app shows usage after a run, not a rate card. */
export const modelsForApp = (env = process.env) => {
  const def = defaultTeamWorkflowModel(env);
  return TEAM_WORKFLOW_MODELS.map(({ id, label, vendor, logo, provider }) => ({
    id, label, vendor, logo, provider, configured: Boolean(resolveRunnableModel(id, env)), default: id === def,
  }));
};

// ── Spend ────────────────────────────────────────────────────────────────────
// A hard cap per workspace per calendar month (UTC), in what the runs cost US. A run that would
// start past it is refused before any model call. It is a safety limit, not the price: what the
// workspace is charged is `billable_usd` on each usage row, which billing reads later.
export const MONTHLY_SPEND_CAP_USD = Number(process.env.TEAM_WORKFLOW_MONTHLY_CAP_USD) > 0
  ? Number(process.env.TEAM_WORKFLOW_MONTHLY_CAP_USD) : 50;

// billable = cost x markup. 1 until a price is set (open question on GET-1438).
export const USAGE_MARKUP = Number(process.env.TEAM_WORKFLOW_USAGE_MARKUP) > 0
  ? Number(process.env.TEAM_WORKFLOW_USAGE_MARKUP) : 1;

/** Limits on one run: model rounds and output tokens per round. */
export const RUN_LIMITS = Object.freeze({ maxTurns: 8, maxTokens: 4000 });
