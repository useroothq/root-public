// Unit tests for ingestion hardening: temperature deprecation guard + known competitor tagging.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelDeprecatesTemperature } from '../dist/llm/modelDoor.mjs';
import { buildSortPrompt } from '../dist/engineV2/prompts.mjs';
import { ensureCompetitorSignals } from '../dist/engineV2/run.mjs';

test('modelDeprecatesTemperature flags Claude 5.5+ and leaves older / non-Claude models alone', () => {
  assert.equal(modelDeprecatesTemperature('claude-haiku-5-5'), true);
  assert.equal(modelDeprecatesTemperature('claude-sonnet-5-5-20261001'), true);
  assert.equal(modelDeprecatesTemperature('anthropic/claude-opus-5.5'), true);
  assert.equal(modelDeprecatesTemperature('claude-sonnet-6'), true);
  assert.equal(modelDeprecatesTemperature('claude-haiku-4-5'), false);
  assert.equal(modelDeprecatesTemperature('claude-sonnet-5'), false);
  assert.equal(modelDeprecatesTemperature('openai/gpt-6-luna'), false);
  assert.equal(modelDeprecatesTemperature(''), false);
});

test('buildSortPrompt includes known competitors when provided', () => {
  const p = buildSortPrompt({
    ourCompany: 'Acme',
    whatWeSell: 'Onboarding software',
    items: 'i1 [learned] Uses Halvara for CS',
    competitors: ['Halvara', 'Fernpoint'],
  });
  assert.match(p.system, /Known competitors on file: Halvara, Fernpoint/);
  assert.match(p.system, /MUST get section "competition"\s+and signal "competitor"/);
});

test('ensureCompetitorSignals promotes untagged buyer facts naming known competitors on sale/customer calls', () => {
  const items = [
    { id: 'i1', kind: 'learned', fact: 'Currently using Halvara for customer success', quote: 'we already pay for Halvara', section: 'notes', signal: null },
    { id: 'i2', kind: 'learned', fact: 'Budget is frozen until Q2', quote: 'budget frozen', section: 'buying', signal: { type: 'budget', amount: null } },
    { id: 'i3', kind: 'ours', fact: 'We explained how we differ from Halvara', quote: 'unlike Halvara', section: 'notes', signal: null },
    { id: 'i4', kind: 'learned', fact: 'Mentions Fernpoint as alternative', quote: 'looking at Fernpoint', section: 'situation', signal: null },
  ];
  const out = ensureCompetitorSignals(items, {
    frame: { type: 'sale', discussed: [{ name: 'Fernpoint', what: 'competitor' }] },
    competitors: ['Halvara'],
  });
  assert.equal(out[0].section, 'competition');
  assert.deepEqual(out[0].signal, { type: 'competitor', name: 'Halvara', stance: 'mentioned' });
  // Existing signal is preserved untouched.
  assert.equal(out[1].signal.type, 'budget');
  // Our-side items are never promoted.
  assert.equal(out[2].signal, null);
  // Frame-discussed competitor is also promoted.
  assert.equal(out[3].section, 'competition');
  assert.equal(out[3].signal.name, 'Fernpoint');

  // Non-sale calls (e.g. network) are untouched.
  const net = ensureCompetitorSignals([items[0]], { frame: { type: 'network' }, competitors: ['Halvara'] });
  assert.equal(net[0].signal, null);
});
