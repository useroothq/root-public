// Stage conversion and pipeline created (GET-1930): one definition each, in the registry.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stageConversion, pipelineCreated, STAGE_CONVERSION_MIN_DEALS, METRICS } from '../dist/index.js';

const at = (d) => new Date(Date.UTC(2026, 0, d)).toISOString();
const walk = (id, ...steps) => steps.map(([stage, d]) => ({ entity_id: id, value: stage, observed_at: at(d) }));

test('stage conversion: the team\'s own ladder, entered and went further (a loss is never a step forward), re-syncs not counted twice', () => {
  const obs = [
    ...walk('a', ['Discovery', 1], ['Discovery', 2], ['Demo', 5], ['Proposal', 12], ['Closed Won', 20]),
    ...walk('b', ['Discovery', 1], ['Demo', 3], ['Closed Lost', 9]),
    ...walk('c', ['Discovery', 2], ['Closed Lost', 4]),
    ...walk('d', ['Discovery', 3], ['Demo', 10]),
  ];
  const r = stageConversion(obs);
  assert.equal(r.deals, 4);
  assert.deepEqual(r.rows.map(x => x.stage), ['Discovery', 'Demo', 'Proposal']);
  const disc = r.rows[0];
  assert.equal(disc.entered, 4);
  assert.equal(disc.advanced, 3, 'a, b and d reached Demo; c was lost from Discovery');
  assert.equal(disc.conversion_pct, 75);
  const demo = r.rows[1];
  assert.equal(demo.entered, 3);
  assert.equal(demo.advanced, 1, 'only a went past Demo; a loss is not a step forward');
  assert.equal(demo.conversion_pct, 33.3);
});

test('pipeline created: value by outcome, deals with no amount counted beside it', () => {
  const r = pipelineCreated([
    { value_usd: 100000, outcome: 'won' }, { value_usd: 50000, outcome: 'lost' },
    { value_usd: 50000, outcome: 'open' }, { value_usd: null, outcome: 'open' },
  ]);
  assert.equal(r.created_usd, 200000);
  assert.equal(r.deals, 4);
  assert.equal(r.deals_without_amount, 1);
  assert.deepEqual(r.by_outcome.map(x => [x.outcome, x.value_usd, x.share_pct]), [['won', 100000, 50], ['lost', 50000, 25], ['open', 50000, 25]]);
  assert.match(r.definition, /opened in the CRM/);
});

test('both are in the registry with their definitions', () => {
  assert.equal(METRICS.stage_conversion.compute, 'stageConversion');
  assert.equal(METRICS.pipeline_created.compute, 'pipelineCreated');
  assert.match(METRICS.stage_conversion.definition(), new RegExp(`fewer than ${STAGE_CONVERSION_MIN_DEALS} deals`));
});
