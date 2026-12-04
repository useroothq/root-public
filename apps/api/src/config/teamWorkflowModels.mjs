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

export const TEAM_WORKFLOW_MODELS = Object.freeze([
  Object.freeze({ id: 'kimi-k2.6',         label: 'Kimi K2.6',         vendor: 'Moonshot AI', logo: 'moonshot', openrouterId: 'moonshotai/kimi-k2.6',        context: 262144,  inPerMTok: 0.65, outPerMTok: 3.41 }),
  Object.freeze({ id: 'deepseek-v4-pro',   label: 'DeepSeek V4 Pro',   vendor: 'DeepSeek',    logo: 'deepseek', openrouterId: 'deepseek/deepseek-v4-pro',    context: 1048576, inPerMTok: 0.9,  outPerMTok: 1.5 }),
  Object.freeze({ id: 'qwen3.7-plus',      label: 'Qwen3.7 Plus',      vendor: 'Alibaba',     logo: 'qwen',     openrouterId: 'qwen/qwen3.7-plus',           context: 1000000, inPerMTok: 0.32, outPerMTok: 1.28 }),
  Object.freeze({ id: 'glm-5.2',           label: 'GLM 5.2',           vendor: 'Z.ai',        logo: 'zai',      openrouterId: 'z-ai/glm-5.2',                context: 1048576, inPerMTok: 0.62, outPerMTok: 2.42 }),
  Object.freeze({ id: 'llama-4-maverick',  label: 'Llama 4 Maverick',  vendor: 'Meta',        logo: 'meta',     openrouterId: 'meta-llama/llama-4-maverick', context: 524288,  inPerMTok: 0.35, outPerMTok: 1.0 }),
]);

export const DEFAULT_TEAM_WORKFLOW_MODEL = 'kimi-k2.6';

const BY_ID = new Map(TEAM_WORKFLOW_MODELS.map((m) => [m.id, m]));

/** The model for a stored key; an unknown or empty key is the default. Pure. */
export function teamWorkflowModel(id) {
  return BY_ID.get(String(id ?? '').trim()) ?? BY_ID.get(DEFAULT_TEAM_WORKFLOW_MODEL);
}

/** Is this a key the picker offers? Pure. */
export const isTeamWorkflowModel = (id) => BY_ID.has(String(id ?? '').trim());

/** What the app's picker needs. No prices: the app shows usage after a run, not a rate card. */
export const modelsForApp = () => TEAM_WORKFLOW_MODELS.map(({ id, label, vendor, logo }) => ({ id, label, vendor, logo, default: id === DEFAULT_TEAM_WORKFLOW_MODEL }));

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
