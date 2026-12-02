// A Play's AI steps name models that run here (GET-1517): unknown ones are refused with the menu,
// another source's save with a note naming what runs instead. Pure, plus the routes wired to it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stepModelsCheck } from '../src/lib/playModelCheck.mjs';

const agent = (model) => ({ type: 'agent', config: { mode: 'write', prompt: 'x', model } });

test('known models and the legacy values pass with nothing to say', () => {
  for (const m of [undefined, 'root', 'sonnet', 'glm-5.2', 'deepseek-v4.1-flash']) {
    const r = stepModelsCheck([agent(m)], 'credits');
    assert.equal(r.fail, null, String(m));
    assert.deepEqual(r.warnings, [], String(m));
  }
});

test('a model no source has is refused, with the models that run here', () => {
  const r = stepModelsCheck([{ type: 'memory' }, agent('gpt-2')], 'claude');
  assert.equal(r.fail.error, 'unknown_model');
  assert.match(r.fail.message, /gpt-2/);
  assert.deepEqual(r.fail.models, ['claude-haiku-5-5', 'claude-sonnet-5', 'claude-opus-5-5']);
});

test("another source's model saves, and says what it runs on instead", () => {
  const r = stepModelsCheck([agent('claude-opus-5-5')], 'credits');
  assert.equal(r.fail, null);
  assert.equal(r.warnings.length, 1);
  assert.match(r.warnings[0], /runs on GLM 5\.2/);
});

test('create and update check the models; GET /models serves the menu', async () => {
  const src = await readFile(new URL('../src/routes/v2/revPlays.mjs', import.meta.url), 'utf8');
  assert.equal((src.match(/stepModelsCheck\(steps,/g) ?? []).length, 2, 'create and update');
  assert.match(src, /revPlaysV2Router\.get\('\/models'/);
  assert.ok(src.indexOf("get('/models'") < src.indexOf("get('/:id'"), '/models is matched before /:id');
});

test('an edit is not refused for a model the Play already had', () => {
  const steps = [agent('some-old-model')];
  assert.equal(stepModelsCheck(steps, 'credits').fail?.error, 'unknown_model');
  assert.equal(stepModelsCheck(steps, 'credits', { stored: ['some-old-model'] }).fail, null);
  assert.equal(stepModelsCheck([agent('openrouter:glm-5.2')], 'credits').fail?.error, 'unknown_model', 'OpenRouter is not wired yet');
});

test('every AI step names a model; the refusal carries the menu (GET-1527)', () => {
  const steps = [{ id: 'find', type: 'find_companies', config: {} }, { id: 'fit', type: 'icp_check', config: {} }, { id: 'write', ...agent(undefined) }];
  const r = stepModelsCheck(steps, 'credits', { require: true, menu: 'MENU TEXT' });
  assert.equal(r.fail.error, 'model_required');
  assert.match(r.fail.message, /write \(AI step\)/);
  assert.doesNotMatch(r.fail.message, /ICP check/, 'the ICP check is not asked for one');
  assert.match(r.fail.message, /MENU TEXT/);
  assert.equal(stepModelsCheck(steps, 'credits').fail, null, 'not required: a trigger-only edit of a stored Play');
});

// GET-1546: the ICP check's model is Root's choice (Jev, else the cheapest model).
test('an ICP check needs no model, and one given is ignored, never refused', () => {
  assert.equal(stepModelsCheck([{ type: 'icp_check', config: {} }, agent('claude-haiku-5-5')], 'claude', { require: true }).fail, null);
  assert.equal(stepModelsCheck([{ type: 'icp_check', config: { model: 'claude-opus-5-5' } }], 'claude', { require: true }).fail, null);
  assert.equal(stepModelsCheck([{ type: 'icp_check', config: { model: '<model>' } }], 'credits', { require: true }).fail, null, 'an old recipe placeholder no longer blocks a save');
});
