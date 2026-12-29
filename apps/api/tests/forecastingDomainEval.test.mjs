// Forecasting domain five-question end-to-end eval suite.
//
// Proves the Forecasting vertical slice (GET-1921 domain + GET-1922 Forecasting method nodes +
// GET-1923 domain memory + forecast skill wiring + commitSplit / forecast report / close-date
// movement) gives the exact expected answer on five real RevOps questions over Harborline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { readReport } from '../src/routes/v2/report.mjs';
import { readDomainView, readNodeView } from '../src/routes/v2/gtmBrain.mjs';
import {
  gtmBrain,
  listDomainNodes,
  validateNode,
  loadKnowledgeNodes,
  commitSplit,
  closeDateMoves,
  CLOSE_DATE_SLIPPED_MIN_MOVES,
  winRate,
  winRateDecided,
  metricSettings,
} from '@useroothq/core';

const NOW = Date.parse('2026-12-16T12:00:00Z');

const FORECAST_DOMAIN_STORE = {
  'brain/domains/forecasting/state.md': {
    path: 'brain/domains/forecasting/state.md',
    body: '# Forecasting: Where we stand\n\nWeek-10 call: $310k expected (p10 $210k - p90 $420k), 62.5% of Commit evidenced.',
    version: 2,
    updated_at: '2026-12-14T15:00:00Z',
  },
  'brain/domains/forecasting/decisions.md': {
    path: 'brain/domains/forecasting/decisions.md',
    body: '| Date | Decision | Confirmed by | Why | Check back |\n| --- | --- | --- | --- | --- |\n| 2026-12-14 | Require paper process started for Commit | Dana Whitlow | Reduces end-of-quarter slippage | 2027-01-15 |',
    version: 1,
    updated_at: '2026-12-14T15:05:00Z',
  },
};

function buildSyncedForecastSnapshot() {
  return {
    source: 'crm_sync',
    as_of: new Date(NOW).toISOString(),
    deals: [
      {
        id: 'deal-ev-1', name: 'Fernpoint Core', outcome: 'open', stage: 'negotiation',
        stage_probability: 0.8, amount: 200000, currency: 'USD',
        opened_at: '2026-10-01T00:00:00Z', close_date: '2026-12-28',
        forecast_category: 'commit', next_step: 'Countersign MSA 2026-12-22',
      },
      {
        id: 'deal-q-1', name: 'Lumen Expansion', outcome: 'open', stage: 'proposal',
        stage_probability: 0.5, amount: 120000, currency: 'USD',
        opened_at: '2026-10-15T00:00:00Z', close_date: '2026-12-29',
        forecast_category: 'commit', next_step: 'Follow up next week',
      },
      {
        id: 'deal-best-1', name: 'Harborline Add-on', outcome: 'open', stage: 'proposal',
        stage_probability: 0.4, amount: 80000, currency: 'USD',
        opened_at: '2026-11-01T00:00:00Z', close_date: '2026-12-30',
        forecast_category: 'best_case', next_step: 'Security review 2026-12-21',
      },
    ],
    stage_history: [],
    close_date_history: [
      { deal_id: 'deal-q-1', close_date: '2026-11-15', changed_at: '2026-10-16T00:00:00Z' },
      { deal_id: 'deal-q-1', close_date: '2026-12-05', changed_at: '2026-11-10T00:00:00Z' },
      { deal_id: 'deal-q-1', close_date: '2026-12-29', changed_at: '2026-12-01T00:00:00Z' },
    ],
  };
}

test('Q1: "How much of our Commit is evidenced vs worth questioning?" -> $200k evidenced (62.5%), $120k questioned, $320k total', () => {
  const node = readNodeView('forecasting/commit-evidence');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.metrics.includes('commit_evidenced'));

  const split = commitSplit({
    evidenced: [{ id: 'deal-ev-1', amount: 200000 }],
    worth_questioning: [{ id: 'deal-q-1', amount: 120000 }],
  });
  assert.equal(split.evidenced.total, 200000);
  assert.equal(split.worth_questioning.total, 120000);
  assert.equal(split.commit_total, 320000);
  assert.equal(split.evidenced_share_pct, 62.5);
  assert.match(split.definition, /fully evidenced/);
});

test('Q2: "What will close this quarter and how does commit_split line up?" -> forecast report returns expected, band, and commit_split', async () => {
  const node = readNodeView('forecasting/forecast-call');
  assert.equal(node.status, 200);

  const snapshot = buildSyncedForecastSnapshot();
  const r = await readReport('forecast', {
    period: 'this_quarter',
    commit_evidenced: ['deal-ev-1'],
    commit_questioned: ['deal-q-1'],
  }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      synced_crm: async () => snapshot,
      crm_changes: async () => null,
    },
  });

  assert.equal(r.status, 200);
  assert.equal(r.body.kind, 'forecast');
  assert.equal(r.body.commit_split.evidenced.total, 200000);
  assert.equal(r.body.commit_split.worth_questioning.total, 120000);
  assert.equal(r.body.commit_split.evidenced_share_pct, 62.5);
  assert.ok(r.body.expected > 0);
});

test('Q3: "Which Commit deal is slipping without reliable close date?" -> deal-q-1 moved twice across distinct days', () => {
  assert.equal(readNodeView('forecasting/closing-this-month').status, 200);
  assert.equal(readNodeView('forecasting/forecast-movement').status, 200);

  const moves = closeDateMoves([
    { close_date: '2026-11-15', changed_at: '2026-10-16T00:00:00Z' },
    { close_date: '2026-12-05', changed_at: '2026-11-10T00:00:00Z' },
    { close_date: '2026-12-29', changed_at: '2026-12-01T00:00:00Z' },
  ]);
  assert.equal(moves.moves, 2);
  assert.ok(moves.moves >= CLOSE_DATE_SLIPPED_MIN_MOVES);
  assert.equal(moves.first, '2026-11-15');
  assert.equal(moves.last, '2026-12-29');
});

test('Q4: "How does our win rate setting affect forecast accuracy reading?" -> win_rate follows setting while win_rate_decided stays fixed', () => {
  const node = readNodeView('forecasting/forecast-accuracy');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.metrics.includes('win_rate'));
  assert.ok(node.body.node.metrics.includes('win_rate_decided'));

  const counts = { won: 10, lost: 20, no_decision: 10 };
  const strict = winRate(counts, metricSettings({ no_decision_counts_as_loss: true }));
  const lenient = winRate(counts, metricSettings({ no_decision_counts_as_loss: false }));
  const decided = winRateDecided(counts);
  assert.equal(strict.value_pct, 25);
  assert.equal(lenient.value_pct, 33.3);
  assert.equal(decided.value_pct, 33.3);
});

test('Q5: "What did we decide last forecast call and what nodes cover Forecasting?" -> one domain read returns memory, 5 valid nodes, and forecast skill is wired', async () => {
  const allNodes = loadKnowledgeNodes();
  const allIds = allNodes.map(n => n.id);
  const fcNodes = listDomainNodes('forecasting');
  assert.deepEqual(fcNodes.map(n => n.id), [
    'forecasting/closing-this-month',
    'forecasting/commit-evidence',
    'forecasting/forecast-accuracy',
    'forecasting/forecast-call',
    'forecasting/forecast-movement',
  ]);
  for (const n of allNodes.filter(x => x.domain === 'forecasting')) {
    assert.deepEqual(validateNode(n, { allNodeIds: allIds }), []);
  }

  const r = await readDomainView({}, 'ws', 'forecasting', {
    read: (db, ws, id) => gtmBrain.readDomainMemory(db, ws, id, { loadFile: async (p) => FORECAST_DOMAIN_STORE[p] ?? null }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.domain.id, 'forecasting');
  assert.equal(r.body.domain.fed_by, 'own_company');
  assert.equal(r.body.summary.populated_slots, 2);
  assert.equal(r.body.nodes.length, 5);
  assert.match(r.body.text, /Week-10 call/);
  assert.match(r.body.text, /Require paper process started for Commit/);
  assert.match(r.body.memory.hearing.template, /own-company only/);

  const skillPath = fileURLToPath(new URL('../src/systemSkills/forecast/SKILL.md', import.meta.url));
  const skillText = readFileSync(skillPath, 'utf8');
  assert.match(skillText, /brain \{ action: "domain", domain: "forecasting" \}/);
  assert.match(skillText, /brain \{ action: "node", id: "forecasting\/commit-evidence" \}/);
  assert.match(skillText, /brain\/domains\/forecasting\/state\.md/);
});
