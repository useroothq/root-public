// GET-1928: Pipeline domain's five-question end-to-end eval suite.
//
// Proves the complete Pipeline vertical slice (GET-1921 domains + GET-1922 method nodes +
// GET-1923 domain memory + GET-1930 pipeline coverage, stage conversion, pipeline created and
// sales capacity) gives the exact expected answer on five real RevOps questions over one
// invented workspace (Harborline).
import test from 'node:test';
import assert from 'node:assert/strict';

import { readReport } from '../src/routes/v2/report.mjs';
import { readDomainView, readNodeView } from '../src/routes/v2/gtmBrain.mjs';
import {
  gtmBrain,
  targetsFromText,
  capacityFromText,
  stageConversion,
  pipelineCreated,
  closeDateMoves,
  CLOSE_DATE_SLIPPED_MIN_MOVES,
  quietDeals,
  metricSettings,
} from '@useroothq/core';

const NOW = Date.parse('2026-12-16T12:00:00Z');

const TARGETS_MD = [
  '---',
  'title: Targets',
  'currency: USD',
  '---',
  '| Period | New business target | Confirmed |',
  '| --- | --- | --- |',
  '| 2027-Q1 | $400,000 | 2026-12-10 |',
].join('\n');

const CAPACITY_MD = [
  '---',
  'title: Capacity',
  'currency: USD',
  '---',
  '| Rep | Role | Start | End | Ramp (months) | Quarterly quota | Confirmed |',
  '| --- | --- | --- | --- | --- | --- | --- |',
  '| Dana Whitlow | AE | 2026-01-01 | - | 3 | $150,000 | 2026-12-10 |',
  '| Samira Patel | AE | 2027-01-01 | - | 3 | $150,000 | 2026-12-10 |',
  '| Planned AE #1 | AE | 2027-04-01 | - | 3 | $150,000 | 2026-12-10 |',
].join('\n');

const DOMAIN_STORE = {
  'brain/domains/pipeline/state.md': {
    path: 'brain/domains/pipeline/state.md',
    body: '# Pipeline and deals: Where we stand\n\nHygiene score 78/100 on 2026-12-15. Q1 coverage 3.0x against 4.0x needed ($400k gap).',
    version: 1,
    updated_at: '2026-12-15T14:00:00Z',
  },
  'brain/domains/pipeline/decisions.md': {
    path: 'brain/domains/pipeline/decisions.md',
    body: '| Date | Decision | Confirmed by | Why | Check back |\n| --- | --- | --- | --- | --- |\n| 2026-12-15 | Clean past-due deals every Friday | Dana Whitlow | Keeps coverage honest | 2027-01-15 |',
    version: 1,
    updated_at: '2026-12-15T14:05:00Z',
  },
};

function buildCoverageSnapshot() {
  const deals = [];
  // 10 won, 30 lost in the last 12 months -> 25.0% win rate (40 closed deals, stable)
  for (let i = 0; i < 10; i++) {
    deals.push({
      id: `won-${i}`, name: `Harborline Win ${i}`, outcome: 'won', stage: 'closed_won',
      amount: 50000, opened_at: '2026-06-01T00:00:00Z', closed_at: '2026-09-15T00:00:00Z', close_date: '2026-09-15',
    });
  }
  for (let i = 0; i < 30; i++) {
    deals.push({
      id: `lost-${i}`, name: `Harborline Loss ${i}`, outcome: 'lost', stage: 'closed_lost',
      amount: 40000, opened_at: '2026-06-01T00:00:00Z', closed_at: '2026-09-20T00:00:00Z', close_date: '2026-09-20',
    });
  }
  // $1.2M open closing inside 2027-Q1
  deals.push(
    { id: 'open-1', name: 'Fernpoint Core', outcome: 'open', stage: 'proposal', amount: 700000, opened_at: '2026-11-01T00:00:00Z', close_date: '2027-02-15' },
    { id: 'open-2', name: 'Lumen Expansion', outcome: 'open', stage: 'discovery', amount: 500000, opened_at: '2026-11-15T00:00:00Z', close_date: '2027-03-10' },
    // Past-due deal and missing-amount deal: excluded from coverage and flagged in caveats
    { id: 'past-due', name: 'Old Deal', outcome: 'open', stage: 'proposal', amount: 100000, opened_at: '2026-08-01T00:00:00Z', close_date: '2026-11-01' },
    { id: 'no-amount', name: 'Unpriced Deal', outcome: 'open', stage: 'discovery', amount: null, opened_at: '2026-12-01T00:00:00Z', close_date: '2027-02-20' },
  );
  return { as_of: new Date(NOW).toISOString(), deals, stage_history: [], close_date_history: [] };
}

test('Q1: "Do we have enough pipeline for next quarter?" -> $1.6M required, $1.2M open, $400k gap, never invents missing target', async () => {
  const node = readNodeView('pipeline/pipeline-coverage');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.metrics.includes('pipeline_coverage'));

  const targets = targetsFromText(TARGETS_MD);
  const snapshot = buildCoverageSnapshot();
  const r = await readReport('coverage', { period: 'next_quarter' }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      targets: async () => targets,
      metric_settings: async () => metricSettings(),
      synced_crm: async () => snapshot,
      decided_close_history: async () => [],
    },
  });

  assert.equal(r.status, 200);
  assert.equal(r.body.params.period, '2027-Q1');
  assert.equal(r.body.status, 'ok');
  assert.equal(r.body.basis, 'win_rate');
  assert.equal(r.body.remaining_target_usd, 400000);
  assert.equal(r.body.required_pipeline_usd, 1600000);
  assert.equal(r.body.open_pipeline_usd, 1200000);
  assert.equal(r.body.coverage_x, 3);
  assert.equal(r.body.needed_coverage_x, 4);
  assert.equal(r.body.pipeline_gap_usd, 400000);

  // Asking for a period with no target must ask, never assume from Q1
  const q2 = await readReport('coverage', { period: '2027-Q2' }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      targets: async () => targets,
      metric_settings: async () => metricSettings(),
      synced_crm: async () => snapshot,
      decided_close_history: async () => [],
    },
  });
  assert.equal(q2.status, 200);
  assert.equal(q2.body.status, 'no_target');
  assert.match(q2.body.ask, /brain\/TARGETS\.md/);
});

test('Q2: "Do we have enough ramped sales capacity for next quarter?" -> 1.5 ramped FTE, $225k capacity, $175k gap vs $400k target', async () => {
  const node = readNodeView('pipeline/sales-capacity');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.metrics.includes('sales_capacity'));

  const r = await readReport('capacity', { period: 'next_quarter' }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      capacity: async () => capacityFromText(CAPACITY_MD),
      targets: async () => targetsFromText(TARGETS_MD),
    },
  });

  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'ok');
  assert.deepEqual(r.body.headcount, { total: 3, active: 2, ramped: 1, ramping: 1, not_started: 1, departed: 0 });
  assert.equal(r.body.ramped_fte, 1.5);
  assert.equal(r.body.sales_capacity_usd, 225000);
  assert.equal(r.body.ramp_cost_usd, 75000);
  assert.equal(r.body.target_usd, 400000);
  assert.equal(r.body.capacity_coverage_pct, 56.3);
  assert.equal(r.body.capacity_gap_usd, 175000);
});

test('Q3: "Where are deals dropping out of our funnel, and how much pipeline did we create?" -> 60% Discovery, losses never count as forward', () => {
  assert.equal(readNodeView('pipeline/stage-conversion').status, 200);
  assert.equal(readNodeView('pipeline/pipeline-creation').status, 200);

  const obs = [];
  // 10 deals enter Discovery: 6 advance to Proposal (4 won, 2 lost), 4 lost straight from Discovery
  for (let i = 0; i < 4; i++) {
    obs.push(
      { entity_id: `d-won-${i}`, value: 'Discovery', observed_at: '2026-10-01T00:00:00Z' },
      { entity_id: `d-won-${i}`, value: 'Proposal', observed_at: '2026-10-15T00:00:00Z' },
      { entity_id: `d-won-${i}`, value: 'Closed Won', observed_at: '2026-11-01T00:00:00Z' },
    );
  }
  for (let i = 0; i < 2; i++) {
    obs.push(
      { entity_id: `d-plost-${i}`, value: 'Discovery', observed_at: '2026-10-01T00:00:00Z' },
      { entity_id: `d-plost-${i}`, value: 'Proposal', observed_at: '2026-10-15T00:00:00Z' },
      { entity_id: `d-plost-${i}`, value: 'Closed Lost', observed_at: '2026-11-01T00:00:00Z' },
    );
  }
  for (let i = 0; i < 4; i++) {
    obs.push(
      { entity_id: `d-dlost-${i}`, value: 'Discovery', observed_at: '2026-10-01T00:00:00Z' },
      { entity_id: `d-dlost-${i}`, value: 'Closed Lost', observed_at: '2026-10-20T00:00:00Z' },
    );
  }

  const funnel = stageConversion(obs);
  const disc = funnel.rows.find(s => s.stage === 'Discovery');
  const prop = funnel.rows.find(s => s.stage === 'Proposal');
  assert.equal(disc.entered, 10);
  assert.equal(disc.advanced, 6);
  assert.equal(disc.conversion_pct, 60);
  assert.equal(prop.entered, 6);
  assert.equal(prop.advanced, 4);

  const created = pipelineCreated([
    { outcome: 'won', value_usd: 100000 },
    { outcome: 'open', value_usd: 250000 },
    { outcome: 'open', value_usd: null },
    { outcome: 'lost', value_usd: 50000 },
  ]);
  assert.equal(created.created_usd, 400000);
  assert.equal(created.deals, 4);
  assert.equal(created.deals_without_amount, 1);
  assert.equal(created.by_outcome.find(x => x.outcome === 'won').value_usd, 100000);
  assert.equal(created.by_outcome.find(x => x.outcome === 'open').value_usd, 250000);
});

test('Q4: "Which deals are slipping and which have gone quiet?" -> slipped >=2 moves on distinct days, quiet follows workspace threshold', () => {
  assert.equal(readNodeView('pipeline/deal-slippage').status, 200);
  assert.equal(readNodeView('pipeline/quiet-deals').status, 200);

  const slipped = closeDateMoves([
    { close_date: '2026-11-30', changed_at: '2026-10-01T10:00:00Z' },
    { close_date: '2026-12-31', changed_at: '2026-11-15T10:00:00Z' },
    { close_date: '2027-01-31', changed_at: '2026-12-10T10:00:00Z' },
  ]);
  assert.ok(slipped.moves >= CLOSE_DATE_SLIPPED_MIN_MOVES);

  const sameDayFix = closeDateMoves([
    { close_date: '2026-12-31', changed_at: '2026-11-01T10:00:00Z' },
    { close_date: '2027-01-15', changed_at: '2026-11-01T11:00:00Z' },
  ]);
  assert.equal(sameDayFix.moves, 0);

  const deals = [
    { id: 'q1', last_activity_at: '2026-11-25T00:00:00Z', opened_at: '2026-10-01T00:00:00Z' }, // 21 days quiet
    { id: 'a1', last_activity_at: '2026-12-12T00:00:00Z', opened_at: '2026-10-01T00:00:00Z' }, // 4 days quiet
  ];
  assert.equal(quietDeals(deals, metricSettings({ quiet_after_days: 14 }), NOW).count, 1);
  assert.equal(quietDeals(deals, metricSettings({ quiet_after_days: 30 }), NOW).count, 0);
});

test('Q5: "What did we decide last time in Pipeline, and what is our baseline?" -> one domain read returns memory, templates and all 7 nodes', async () => {
  const r = await readDomainView({}, 'ws', 'pipeline', {
    read: (db, ws, id) => gtmBrain.readDomainMemory(db, ws, id, { loadFile: async (p) => DOMAIN_STORE[p] ?? null }),
  });

  assert.equal(r.status, 200);
  assert.equal(r.body.domain.id, 'pipeline');
  assert.equal(r.body.summary.populated_slots, 2);
  assert.equal(r.body.nodes.length, 7);
  assert.match(r.body.text, /Hygiene score 78\/100/);
  assert.match(r.body.text, /Clean past-due deals every Friday/);
  assert.match(r.body.text, /Pipeline coverage \[pipeline\/pipeline-coverage\]/);
  assert.match(r.body.memory.hearing.template, /Evidence rule:/);
});
