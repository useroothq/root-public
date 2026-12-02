// A Play's AI step names the model that runs it (GET-1517): the resolver the step engine, the Plays
// list and the agent's menu all read. Pure.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  PLAY_MODELS, modelsFor, defaultModelFor, playSourceOf, isPlayModel, resolvePlayModel, runnerModelsFor, playModelLabel, playModelMenu,
} from '../dist/services/playModels.mjs';
import { runnerOptions } from '../dist/services/workflowOwnPlan.mjs';
import { creditsAsk } from '../dist/services/automationRun.mjs';

test('every source has exactly one default, and ids are unique within a source', () => {
  for (const source of ['credits', 'claude', 'codex', 'openrouter']) {
    const list = modelsFor(source);
    assert.ok(list.length > 0, source);
    assert.equal(list.filter((m) => m.default).length, 1, source);
    assert.equal(new Set(list.map((m) => m.id)).size, list.length, source);
    assert.equal(list[0], defaultModelFor(source), `${source}: default first`);
  }
  for (const m of PLAY_MODELS) assert.ok(m.label && m.run && m.good_for && m.cost, m.id);
});

test('who pays decides the source', () => {
  assert.equal(playSourceOf('credits'), 'credits');
  assert.equal(playSourceOf(undefined), 'credits');
  assert.equal(playSourceOf('own_plan', 'claude'), 'claude');
  assert.equal(playSourceOf('own_plan', 'codex'), 'codex');
  assert.equal(playSourceOf('own_plan', null), 'claude', 'a runner of unknown kind is Claude, the runner default');
});

test('no model, or the editor\'s "Root", runs the source default: a real model name, never "default"', () => {
  for (const model of [null, undefined, '', 'root']) {
    assert.equal(resolvePlayModel({ model }, 'credits').label, 'GLM 5.2');
    assert.equal(resolvePlayModel({ model }, 'claude').label, 'Claude Haiku 5.5');
    assert.equal(resolvePlayModel({ model }, 'codex').label, 'GPT-6.1 Sol');
    assert.equal(resolvePlayModel({ model }, 'credits').is_default, true);
  }
});

test('legacy tiers keep what they meant: on a runner the tier, on credits the default they always ran', () => {
  assert.equal(resolvePlayModel({ model: 'sonnet' }, 'claude').run, 'claude-sonnet-5');
  assert.equal(resolvePlayModel({ model: 'opus' }, 'claude').run, 'claude-opus-5-5');
  assert.equal(resolvePlayModel({ model: 'opus' }, 'codex').effort, 'high');
  const credits = resolvePlayModel({ model: 'sonnet' }, 'credits');
  assert.equal(credits.label, 'GLM 5.2', 'a tier never quietly moves a credits Play onto Sonnet');
  assert.equal(credits.is_default, true);
});

test('a concrete model runs when its source pays', () => {
  const r = resolvePlayModel({ model: 'deepseek-v4.1-flash' }, 'credits');
  assert.equal(r.label, 'DeepSeek V4.1 Flash');
  assert.equal(r.run, 'deepseek/deepseek-v4.1-flash');
  assert.equal(r.is_default, false);
  assert.equal(r.effort, null, 'credits has no effort knob');
  assert.equal(resolvePlayModel({ model: 'claude-opus-5-5' }, 'claude').run, 'claude-opus-5-5');
  assert.equal(resolvePlayModel({ model: 'claude-sonnet-5' }, 'credits').run, 'claude-sonnet-5');
});

test('another source\'s model runs on the nearest one here, and says so', () => {
  const r = resolvePlayModel({ model: 'claude-opus-5-5' }, 'credits');
  assert.equal(r.label, 'GLM 5.2');
  assert.equal(r.requested, 'claude-opus-5-5');
  assert.match(r.note, /Claude Opus 5\.5/);
  const codex = resolvePlayModel({ model: 'claude-opus-4-8' }, 'codex');
  assert.equal(codex.effort, 'high', 'a strong model asked for becomes high effort on Codex');
  const claude = resolvePlayModel({ model: 'deepseek-v4.1-flash' }, 'claude');
  assert.equal(claude.label, 'Claude Haiku 5.5');
  const unknown = resolvePlayModel({ model: 'gpt-2' }, 'credits');
  assert.equal(unknown.label, 'GLM 5.2');
  assert.match(unknown.note, /not a model/);
});

test('isPlayModel: catalog ids and legacy values pass, anything else does not', () => {
  for (const ok of ['glm-5.2', 'claude-haiku-5-5', 'gpt-6.1-sol', 'sonnet', 'root', null]) assert.equal(isPlayModel(ok), true, String(ok));
  for (const bad of ['gpt-2', 'claude', 'sonnet-5']) assert.equal(isPlayModel(bad), false, bad);
});

test('the credits default follows the deploy\'s writing model, named', () => {
  assert.equal(resolvePlayModel(null, 'credits', { writingModel: 'z-ai/glm-5.2' }).label, 'GLM 5.2');
  assert.equal(resolvePlayModel(null, 'credits', { writingModel: 'moonshotai/kimi-k2.6' }).label, 'Kimi K2.6');
  const self = resolvePlayModel(null, 'credits', { writingModel: 'qwen2.5:32b' });
  assert.equal(self.label, 'qwen2.5:32b');
  assert.equal(resolvePlayModel({ model: 'kimi-k2.6' }, 'credits', { writingModel: 'x/y' }).label, 'Kimi K2.6', 'a picked model is not replaced');
});

test('runner calls carry the model for both CLIs; nothing when the step asks for nothing', () => {
  assert.equal(runnerModelsFor({ model: null }), null);
  assert.equal(runnerModelsFor({ model: 'root' }), null);
  assert.deepEqual(runnerModelsFor({ model: 'claude-sonnet-5' }), { claude: { model: 'claude-sonnet-5', effort: 'medium' }, codex: { model: 'gpt-6.1-sol', effort: 'medium' } });
  assert.deepEqual(runnerModelsFor({ model: 'gpt-6.1-sol', effort: 'high' }).codex, { model: 'gpt-6.1-sol', effort: 'high' });
  assert.deepEqual(runnerModelsFor({ model: 'sonnet' }).claude, { model: 'claude-sonnet-5', effort: 'medium' }, 'legacy tier unchanged');
  assert.equal(runnerOptions({ model: 'opus', effort: 'low' }).models.codex.effort, 'low');
});

test('the Plays list names the models its AI steps run on', () => {
  const steps = [{ type: 'memory' }, { type: 'agent', config: { model: 'root' } }, { type: 'slack' }];
  assert.equal(playModelLabel(steps, 'credits').label, 'GLM 5.2');
  assert.equal(playModelLabel(steps, 'claude').label, 'Claude Haiku 5.5');
  const two = [{ type: 'agent', config: { model: 'deepseek-v4.1-flash' } }, { type: 'agent', config: { model: 'claude-sonnet-5' } }];
  assert.equal(playModelLabel(two, 'credits').label, 'DeepSeek V4.1 Flash + Claude Sonnet 5');
  assert.equal(playModelLabel([{ type: 'slack' }], 'credits'), null, 'no AI step, no model');
});

test('the agent\'s menu: what pays, what is connected, the models with what each is for', () => {
  const m = playModelMenu({ source: 'claude', connected: { claude: true } });
  assert.equal(m.default, 'claude-haiku-5-5');
  assert.deepEqual(m.models.map((x) => x.id), ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-opus-5-5']);
  assert.match(m.text, /Claude subscription/);
  assert.match(m.text, /cheapest one that does it well/);
  const c = playModelMenu({ source: 'credits', writingModel: 'moonshotai/kimi-k2.6' });
  assert.equal(c.models.find((x) => x.default)?.id, 'kimi-k2.6');
  assert.match(c.text, /runs on Kimi K2\.6/);
});

test('creditsAsk: the step\'s model reaches the door; the default and the tiers leave the tier alone', async () => {
  const seen = [];
  const door = async (req) => { seen.push(req); return { content: [] }; };
  await creditsAsk({ model: 'kimi-k2.6' }, door)({ tier: 'writing', feature: 'x' });
  await creditsAsk({ model: 'sonnet' }, door)({ tier: 'writing' });
  await creditsAsk(null, door)({ tier: 'writing' });
  assert.equal(seen[0].model, 'moonshotai/kimi-k2.6');
  assert.equal(seen[0].tier, 'writing');
  assert.equal(seen[1].model, undefined);
  assert.equal(seen[2].model, undefined);
});

test('review fixes: win/loss labels follow its own defaults; editor slugs resolve; runner default not pinned here; OpenRouter not saved', () => {
  const wl = [{ type: 'agent', config: { mode: 'pick', job: 'win_loss_reason' } }, { type: 'agent', config: { mode: 'pick', job: 'win_loss_report' } }];
  assert.equal(playModelLabel(wl, 'claude').label, 'Claude Sonnet 5 + Claude Opus 5.5', 'what the engine runs on a subscription');
  assert.equal(playModelLabel(wl, 'credits').label, 'GLM 5.2', 'credits runs the default, as before');
  assert.equal(isPlayModel('anthropic'), true);
  assert.equal(resolvePlayModel({ model: 'anthropic' }, 'credits').label, 'GLM 5.2');
  assert.equal(runnerModelsFor({ model: 'glm-5.2' }), null, 'a credits id leaves the runner on its own default');
  assert.equal(runnerModelsFor({ model: 'haiku' }).claude.model, 'claude-haiku-5-5', 'tiers stay explicit, as before');
  assert.equal(isPlayModel('openrouter:glm-5.2'), false);
});

test('the ICP check\'s model is Root\'s: Jev when set up, else the cheapest; the agent\'s pick is ignored (GET-1546)', async () => {
  const { dataStepModel, callsModel } = await import('../dist/services/playModels.mjs');
  assert.equal(callsModel({ type: 'icp_check' }), true);
  assert.equal(callsModel({ type: 'find_email' }), false);
  assert.deepEqual([dataStepModel({}, { jev: true }).label, dataStepModel({}, { jev: true }).run], ['Jev', 'jev-latest']);
  const router = dataStepModel({}, { jev: false });
  assert.deepEqual([router.label, router.run, router.explicit], ['Jev Router', 'typesafe/jev-router', true], 'no TypeSafe key: Jev Router on OpenRouter (GET-1547)');
  assert.equal(dataStepModel({ model: 'claude-opus-4-8' }, { jev: false }).label, 'Jev Router', 'a model the agent names is ignored');
  const play = [{ type: 'find_companies', config: {} }, { type: 'icp_check', config: {} }, { type: 'find_email', config: {} }];
  assert.equal(playModelLabel(play, 'claude', { jev: true }).label, 'Jev', 'data steps run on Root whoever pays');
  const mixed = [{ type: 'icp_check', config: { model: 'glm-5.2' } }, { type: 'agent', config: { model: 'claude-sonnet-5' } }];
  assert.equal(playModelLabel(mixed, 'credits', { jev: false }).label, 'Jev Router + Claude Sonnet 5');
  assert.match(playModelMenu({ source: 'claude' }).text, /ICP checks \(icp_check\) need no model/);
});
