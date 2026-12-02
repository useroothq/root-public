// The models a Play may name, checked where an agent saves one, and the menu it reads first (GET-1517).
//
// What runs a Play is decided by who pays (workspaces.workflow_ai_source) and, on own plan, by which
// subscription the owner's runner answers on. The catalog and the resolver are in @useroothq/core
// (playModels.mjs); this file only reads the workspace's side of it.
import { workflowAiSource, runnerAgents, playSourceOf, playModelMenu, resolvePlayModel, isPlayModel, modelsFor, writingModel, callsModel } from '@useroothq/core';

/** Who pays for `userId`'s Plays and what is connected: { source, connected }. */
export async function playModelSetup(supabase, workspaceId, userId) {
  const [aiSource, runners] = await Promise.all([
    workflowAiSource(supabase, workspaceId).catch(() => 'credits'),
    runnerAgents(supabase, workspaceId).catch(() => new Map()),
  ]);
  const mine = runners.get(userId) ?? null;
  return {
    source: playSourceOf(aiSource, mine),
    // Connected for this person: their own runner. OpenRouter keys are not wired yet (GET-1517).
    connected: { claude: mine === 'claude', codex: mine === 'codex', openrouter: false },
  };
}

/** The agent's menu for this person's Plays: GET /v2/rev-plays/models. */
export async function playModelMenuFor(supabase, workspaceId, userId) {
  const { source, connected } = await playModelSetup(supabase, workspaceId, userId);
  return playModelMenu({ source, connected, writingModel: writingModel() });
}

/** The models a Play's stored model steps already name, for stepModelsCheck's `stored`. Pure. */
export function storedModels(steps) {
  return (Array.isArray(steps) ? steps : []).filter(callsModel).map(modelOf).filter((m) => m != null).map(String);
}

const modelOf = (s) => s?.config?.model ?? s?.model ?? null;

/**
 * The model steps against what runs here (GET-1517, GET-1527). Every AI step and every ICP check names
 * a model when `require` is on (a create, or an update that sends steps): the agent picks per task,
 * nothing falls to a default unseen. A refusal carries `menu` (the whole list, as text) so an agent
 * whose tool list predates `plays { action: "models" }` can fix it on the next call.
 * An AI step's model is checked against `source`; an ICP check's against Root models (it always
 * runs there). A model no source has is refused unless the Play already had it (`stored`). One another
 * source has saves, with a warning naming what it runs on instead. Pure.
 */
export function stepModelsCheck(steps, source, { stored = [], require = false, menu = null } = {}) {
  const list = Array.isArray(steps) ? steps : [];
  const had = new Set(stored.map(String));
  const refuse = (error, message) => ({ fail: { error, message: menu ? `${message}\n\n${menu}` : message, models: modelsFor(source).map((m) => m.id), data_step_models: modelsFor('credits').map((m) => m.id) }, warnings: [] });
  // Only AI steps name a model (GET-1546). The ICP check's is Root's choice (Jev, else the
  // cheapest model), so one given there is ignored, never required and never refused.
  const picksOwn = (s) => callsModel(s) && s?.type === 'agent';
  const missing = require ? list.filter((s) => picksOwn(s) && modelOf(s) == null) : [];
  if (missing.length) {
    const what = missing.map((s) => `${s.id ? `${s.id} ` : ''}(AI step)`).join(', ');
    return refuse('model_required', `Name a model on every AI step, picked for its job: ${what} has none.`);
  }
  const bad = list.filter(picksOwn).map((s) => ({ s, m: modelOf(s) })).filter(({ m }) => m != null && !had.has(String(m)) && !isPlayModel(m));
  if (bad.length) return refuse('unknown_model', `${[...new Set(bad.map((b) => b.m))].join(', ')} is not a model this step can run on here.`);
  const warnings = [];
  for (const s of list.filter((x) => x?.type === 'agent')) {
    const r = resolvePlayModel(s.config ?? {}, source);
    if (r.note) warnings.push(r.note);
  }
  return { fail: null, warnings: [...new Set(warnings)] };
}
