// The models a Play's AI step can run on (GET-1517). The ONE place this list lives: the step engine
// runs what it resolves to, the Plays list shows it, and the agent that builds a Play reads it as its
// menu. So the name in the list is always the model that ran.
//
// WHAT RUNS A STEP depends on who pays, and that is the workspace's to decide, not the step's:
//   credits    our models, billed to the workspace as usage. Through the model door (modelDoor.mjs).
//   claude     the Play owner's own Claude subscription, through their `root runner`.
//   codex      the Play owner's own ChatGPT/Codex subscription, through their `root runner`.
//   openrouter the workspace's own OpenRouter key. Listed so the agent and the list can name it; not
//              wired to the step engine yet, so it is never offered as connected.
//
// A step stores a model id from its source's list. Anything else still resolves, so nothing that ran
// yesterday breaks: no model, 'root' (the editor's "Root") or an id another source owns runs
// on the source's default; the legacy tiers ('haiku' | 'sonnet' | 'opus') keep what they meant on a
// runner (Claude Haiku/Sonnet/Opus, Codex at low/medium/high effort) and, on credits, keep running
// the default, which is what they have always run there. A tier never quietly moves a Play onto a
// model that costs five times more.
//
// THE LISTS ARE CURATED, not the whole catalogue: models we run in production today, with prices in
// usageCost.mjs. `cost` is relative inside a source (on a subscription it is how fast it uses the
// plan's limits). `good_for` is what the agent reads to pick the cheapest model that does the job.

import { WIN_LOSS_JOBS, winLossModel } from './winLoss.mjs';

export const PLAY_MODEL_SOURCES = Object.freeze({
  credits: { id: 'credits', label: 'Root models', pays: 'Billed to the workspace as usage.' },
  claude: { id: 'claude', label: 'Your Claude subscription', pays: "Runs on the Play owner's Claude plan, through their runner. Costs nothing here; uses their plan's limits." },
  codex: { id: 'codex', label: 'Your ChatGPT (Codex) subscription', pays: "Runs on the Play owner's ChatGPT plan, through their runner. Costs nothing here; uses their plan's limits." },
  openrouter: { id: 'openrouter', label: 'Your OpenRouter key', pays: "Billed to the workspace's own OpenRouter account." },
});

const m = (o) => Object.freeze(o);

/** Every model a step may name, by source. `run` is the id the door or the runner's CLI is given. */
export const PLAY_MODELS = Object.freeze([
  // ── Our models (credits) ── door ids; the door sends claude-* to Claude, the rest to OpenRouter.
  m({ id: 'deepseek-v4.1-flash', source: 'credits', label: 'DeepSeek V4.1 Flash', vendor: 'DeepSeek', logo: 'deepseek', run: 'deepseek/deepseek-v4.1-flash', cost: 'lowest',
    good_for: 'Short structured answers at volume: classify, tag, score, pick rows, one-line fields. Not for prose a person reads.' }),
  m({ id: 'glm-5.2', source: 'credits', label: 'GLM 5.2', vendor: 'Z.ai', logo: 'zai', run: 'z-ai/glm-5.2', cost: 'low', default: true,
    good_for: 'The default writer: follow-up drafts, briefs, call and account summaries, tables and digests.' }),
  m({ id: 'kimi-k2.6', source: 'credits', label: 'Kimi K2.6', vendor: 'Moonshot AI', logo: 'moonshot', run: 'moonshotai/kimi-k2.6', cost: 'low',
    good_for: 'Long reads and longer reports: many calls or a quarter of email at once.' }),
  m({ id: 'claude-haiku-4-5', source: 'credits', label: 'Claude Haiku 4.5', vendor: 'Anthropic', logo: 'anthropic', run: 'claude-haiku-4-5-20251001', cost: 'medium',
    good_for: 'Fast, careful short answers when the open models miss nuance: reply classification, judging a draft.' }),
  m({ id: 'claude-sonnet-5', source: 'credits', label: 'Claude Sonnet 5', vendor: 'Anthropic', logo: 'anthropic', run: 'claude-sonnet-5', cost: 'high',
    good_for: 'Judgment across many sources: win/loss reasons, call coaching, pipeline review, anything the user will act on.' }),
  m({ id: 'claude-opus-4-8', source: 'credits', label: 'Claude Opus 4.8', vendor: 'Anthropic', logo: 'anthropic', run: 'claude-opus-4-8', cost: 'highest',
    good_for: 'The one hard report a run: a win/loss report, a strategy readout. Not for per-account steps.' }),

  // ── The owner's Claude subscription (runner agent 'claude') ──
  m({ id: 'claude-haiku-5-5', source: 'claude', label: 'Claude Haiku 5.5', vendor: 'Anthropic', logo: 'anthropic', run: 'claude-haiku-5-5', effort: 'low', cost: 'low', default: true,
    good_for: 'Most steps: drafts, summaries, tables, classifying. Lightest on the plan.' }),
  m({ id: 'claude-sonnet-5', source: 'claude', label: 'Claude Sonnet 5', vendor: 'Anthropic', logo: 'anthropic', run: 'claude-sonnet-5', effort: 'medium', cost: 'medium',
    good_for: 'Judgment across many sources: win/loss reasons, coaching, pipeline review.' }),
  m({ id: 'claude-opus-5-5', source: 'claude', label: 'Claude Opus 5.5', vendor: 'Anthropic', logo: 'anthropic', run: 'claude-opus-5-5', effort: 'high', cost: 'high',
    good_for: 'The one hard report a run. Uses the plan fastest.' }),

  // ── The owner's ChatGPT subscription (runner agent 'codex'): one model, the choice is its effort ──
  m({ id: 'gpt-6.1-sol', source: 'codex', label: 'GPT-6.1 Sol', vendor: 'OpenAI', logo: 'openai', run: 'gpt-6.1-sol', effort: 'low', cost: 'low', default: true,
    good_for: 'Every step. Set `effort` high for judgment-heavy steps and the one report a run; low for the rest.' }),

  // ── The workspace's own OpenRouter key (not wired yet) ──
  m({ id: 'openrouter:glm-5.2', source: 'openrouter', label: 'GLM 5.2', vendor: 'Z.ai', logo: 'zai', run: 'z-ai/glm-5.2', cost: 'low', default: true,
    good_for: 'The default writer.' }),
  m({ id: 'openrouter:deepseek-v4.1-flash', source: 'openrouter', label: 'DeepSeek V4.1 Flash', vendor: 'DeepSeek', logo: 'deepseek', run: 'deepseek/deepseek-v4.1-flash', cost: 'lowest',
    good_for: 'Short structured answers at volume.' }),
  m({ id: 'openrouter:claude-sonnet-5', source: 'openrouter', label: 'Claude Sonnet 5', vendor: 'Anthropic', logo: 'anthropic', run: 'anthropic/claude-sonnet-5', cost: 'high',
    good_for: 'Judgment across many sources.' }),
]);

export const PLAY_EFFORTS = Object.freeze(['low', 'medium', 'high']);

/** The legacy tiers a step may still carry, as each runner CLI reads them. */
const LEGACY_TIERS = Object.freeze({
  haiku: { claude: 'claude-haiku-5-5', effort: 'low' },
  sonnet: { claude: 'claude-sonnet-5', effort: 'medium' },
  opus: { claude: 'claude-opus-5-5', effort: 'high' },
});

const key = (v) => String(v ?? '').trim().toLowerCase();

/** The models a source offers, default first. Pure. */
export function modelsFor(source) {
  const list = PLAY_MODELS.filter((x) => x.source === source);
  return [...list.filter((x) => x.default), ...list.filter((x) => !x.default)];
}

/** A source's default model. Pure. */
export function defaultModelFor(source) {
  return PLAY_MODELS.find((x) => x.source === source && x.default) ?? PLAY_MODELS.find((x) => x.source === 'credits' && x.default);
}

/** The source a run uses: the workspace's AI source plus, on own plan, which CLI the owner's runner is. Pure. */
export function playSourceOf(aiSource, runnerAgent = null) {
  if (aiSource === 'openrouter') return 'openrouter';
  if (aiSource !== 'own_plan') return 'credits';
  return key(runnerAgent) === 'codex' ? 'codex' : 'claude';
}

// The in-app editor's own-key slugs (GET-528): never run by the step engine, so they run the default.
const LEGACY_SLUGS = new Set(['root', 'anthropic', 'openai']);

/** Is `id` a model a step may be saved with: one a wired source offers, or a legacy value that still resolves? Pure. */
export function isPlayModel(id) {
  const k = key(id);
  if (!k || LEGACY_SLUGS.has(k) || LEGACY_TIERS[k]) return true;
  // OpenRouter keys are not wired to the step engine yet: an id only it offers isn't saved.
  return PLAY_MODELS.some((x) => x.id === k && x.source !== 'openrouter');
}

/** The model settings a step really runs with: a win/loss job's own default when it names none (GET-1381). Pure. */
export function effectiveStepConfig(c = {}) {
  return WIN_LOSS_JOBS.has(c?.job) ? { ...c, ...winLossModel(c.job, c) } : c;
}

/**
 * The model a step runs on, for a source. `step`: the step's config ({ model, effort }) or a model id.
 * -> { id, label, vendor, logo, source, run, effort, is_default, requested, note } Pure.
 *
 * `requested` is what the step named when it isn't what runs (another source's model); `note` says why.
 */
export function resolvePlayModel(step, source = 'credits', { writingModel = null } = {}) {
  const r = resolveIn(step, source);
  // On credits the default is the door's writing model (WRITING_MODEL), which a deploy may set: a
  // self-host points it at its own server. The step then runs whatever that is, so it is named.
  if (source === 'credits' && r.is_default && writingModel && writingModel !== r.run) {
    const known = PLAY_MODELS.find((x) => x.source === 'credits' && x.run === writingModel);
    return known ? { ...r, id: known.id, label: known.label, vendor: known.vendor, logo: known.logo, run: known.run }
      : { ...r, id: writingModel, label: writingModel.split('/').pop(), vendor: writingModel.includes('/') ? writingModel.split('/')[0] : 'Your server', logo: 'model', run: writingModel };
  }
  return r;
}

function resolveIn(step, source) {
  const c = step && typeof step === 'object' ? step : { model: step };
  const asked = key(c.model);
  const effortAsked = PLAY_EFFORTS.includes(key(c.effort)) ? key(c.effort) : null;
  const def = defaultModelFor(source);
  const out = (model, { effort = null, requested = null, note = null } = {}) => ({
    id: model.id, label: model.label, vendor: model.vendor, logo: model.logo, source: model.source, run: model.run,
    effort: source === 'credits' || source === 'openrouter' ? null : effort ?? effortAsked ?? model.effort ?? 'low',
    is_default: model.id === def.id, requested, note,
  });

  if (!asked || LEGACY_SLUGS.has(asked)) return out(def);

  const tier = LEGACY_TIERS[asked];
  if (tier) {
    if (source === 'claude') return out(PLAY_MODELS.find((x) => x.source === 'claude' && x.id === tier.claude));
    if (source === 'codex') return out(def, { effort: effortAsked ?? tier.effort });
    return out(def);   // credits / openrouter: what a tier has always run there
  }

  const own = PLAY_MODELS.find((x) => x.source === source && x.id === asked);
  if (own) return out(own);
  // An id two sources share (claude-sonnet-5): the runner's entry, which carries its effort.
  const other = PLAY_MODELS.find((x) => x.id === asked && x.effort) ?? PLAY_MODELS.find((x) => x.id === asked);
  if (!other) return out(def, { requested: asked, note: `${asked} is not a model a Play can run on, so it runs on ${def.label}.` });
  // Named for another source (the workspace switched who pays): the nearest one here by effort.
  const near = source === 'claude' ? PLAY_MODELS.find((x) => x.source === 'claude' && x.effort === nearestEffort(other)) ?? def : def;
  return out(near, { effort: source === 'codex' ? nearestEffort(other) : null, requested: other.id,
    note: `Set up for ${other.label} on ${PLAY_MODEL_SOURCES[other.source].label.toLowerCase()}; runs on ${near.label} because the workspace now runs Plays on ${PLAY_MODEL_SOURCES[source].label.toLowerCase()}.` });
}

/** How hard a model works, for moving it between sources. Pure. */
function nearestEffort(model) {
  if (model.effort) return model.effort;
  return model.cost === 'high' || model.cost === 'highest' ? 'high' : model.cost === 'medium' ? 'medium' : 'low';
}

/**
 * What a runner call asks each CLI for, from a step (GET-1375's `models`). Null when the step asks for
 * the runner's own default and no effort. Both CLIs get an answer: which one picks the call up is the
 * owner's machine's business. Pure.
 */
export function runnerModelsFor(step) {
  const c = step && typeof step === 'object' ? step : { model: step };
  const asked = key(c.model);
  const effortAsked = PLAY_EFFORTS.includes(key(c.effort)) ? key(c.effort) : null;
  if ((!asked || LEGACY_SLUGS.has(asked)) && !effortAsked) return null;
  const claude = resolvePlayModel(c, 'claude');
  const codex = resolvePlayModel(c, 'codex');
  // Nothing a runner reads (a credits id, an unknown one): the runner's own default (OWN_MODELS), not a
  // copy of it pinned here.
  if (!LEGACY_TIERS[asked] && !effortAsked && claude.is_default && codex.is_default) return null;
  return { claude: { model: claude.run, effort: claude.effort }, codex: { model: codex.run, effort: codex.effort } };
}

// ── Data steps that call a model (GET-1527, GET-1546) ───────────────────────
// The ICP check judges each company or person against the ICP: a model call, always on our credits
// (it runs on the server whoever pays for AI steps). Its model is Root's choice, not the
// agent's: Jev (TypeSafe's decision model) when it is set up, else the cheapest model that writes.
export const MODEL_DATA_STEPS = Object.freeze(['icp_check']);
/** Does this step call a model, so it names one? Pure. */
export const callsModel = (s) => s?.type === 'agent' || MODEL_DATA_STEPS.includes(s?.type);

/**
 * The model an ICP check runs on without a TypeSafe key (GET-1547): OpenRouter's Jev Router, where
 * Jev picks the model and effort per request. Measured on the real check prompt, 8 real candidates:
 * the same verdicts as DeepSeek V4.1 Flash in 16.5 s instead of 35 s, for $0.0015 instead of $0.0050.
 * Built in, never on the menu agents pick from.
 */
export const ICP_CHECK_ROUTER = Object.freeze({ id: 'jev-router', label: 'Jev Router', vendor: 'TypeSafe', logo: 'root', run: 'typesafe/jev-router' });

/**
 * The model an ICP check runs on, chosen by Root (GET-1546, GET-1547): Jev itself when
 * TYPESAFE_API_KEY is set (`jev`: typed answers with probabilities), else Jev Router on OpenRouter.
 * A model the step names is ignored: this is a built-in job, and the agent picking one per Play is
 * how a decision like this ended up on DeepSeek one day and Opus the next. `explicit`: the door is
 * given `run`. Pure but for the env default.
 */
export function dataStepModel(c = {}, { jev = !!(globalThis.process?.env?.TYPESAFE_API_KEY) } = {}) {
  if (jev) return { id: 'jev', label: 'Jev', vendor: 'TypeSafe', logo: 'root', source: 'credits', run: 'jev-latest', effort: null, explicit: true, built_in: true };
  return { ...ICP_CHECK_ROUTER, source: 'credits', effort: null, explicit: true, built_in: true };
}

/** The label a Play's list row shows for its model steps on `source`: one model, or "A + B"; null with none. Pure. */
export function playModelLabel(steps, source = 'credits', opts = {}) {
  const ai = (Array.isArray(steps) ? steps : []).filter(callsModel);
  if (!ai.length) return null;   // no step calls a model
  const seen = new Map();
  for (const s of ai) {
    const p = s.type === 'agent' ? resolvePlayModel(effectiveStepConfig(s.config ?? {}), source, opts)
      : dataStepModel(s.config ?? {}, opts.jev != null ? { jev: opts.jev } : {});
    if (!seen.has(p.id)) seen.set(p.id, p);
  }
  const list = [...seen.values()];
  const one = list[0];
  return {
    id: one.id, label: list.length > 1 ? list.map((p) => p.label).join(' + ') : one.label, vendor: one.vendor, logo: one.logo,
    source, source_label: PLAY_MODEL_SOURCES[source].label, effort: list.length === 1 ? one.effort : null,
  };
}

/**
 * The agent's menu for this workspace (GET-1517): what is connected, what Plays run on, and the models
 * to pick from with what each is good for. `connected`: { claude, codex, openrouter } booleans;
 * `writingModel`: the door's writing model, what a step with no model runs on credits. Pure.
 */
export function playModelMenu({ source = 'credits', connected = {}, writingModel = null } = {}) {
  const def = resolvePlayModel(null, source, { writingModel });
  const models = modelsFor(source).map(({ id, label, vendor, cost, good_for, effort }) =>
    ({ id, label, vendor, cost, good_for, ...(effort ? { effort } : {}), default: id === def.id }));
  const lines = [
    `Plays in this workspace run on ${PLAY_MODEL_SOURCES[source].label}. ${PLAY_MODEL_SOURCES[source].pays}`,
    `Connected: Root models (always)${connected.claude ? ', a Claude subscription' : ''}${connected.codex ? ', a ChatGPT (Codex) subscription' : ''}${connected.openrouter ? ', an OpenRouter key' : ''}.`,
    '',
    'Give every AI step a `model` from this list, picked for its job: the cheapest one that does it well. Say which model you picked and why in one line when you tell the user what you set up.',
    ...models.map((x) => `• ${x.id}${x.default ? ' (default)' : ''}: ${x.label}, ${x.vendor}. Cost ${x.cost}. ${x.good_for}`),
    ...(source === 'claude' || source === 'codex' ? ['', '`effort` (low | medium | high) sets how hard it thinks; leave it out for the model\'s own.'] : []),
    '',
    `With no model a step runs on ${def.label}. Only the models above run here; anything else falls back to ${def.label}.`,
    '',
    'ICP checks (icp_check) need no model: Root runs them on its own decision model, whoever pays for AI steps. Leave `model` off them.',
  ];
  return { source, source_label: PLAY_MODEL_SOURCES[source].label, connected: { credits: true, claude: !!connected.claude, codex: !!connected.codex, openrouter: !!connected.openrouter }, default: def.id, models, text: lines.join('\n') };
}
