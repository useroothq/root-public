// GET-1930: the period's target (brain/TARGETS.md) and pipeline coverage, counted once in the registry.
// The worked example the Pipeline domain is tested on: $400k left to close, a 25% win rate and $1.2M
// open that can close in the period → $1.6M required, a $400k gap, every time.
//
// Run: (cd packages/core && npx tsc) && node --test packages/core/test/pipelineCoverage.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { METRICS, pipelineCoverage, winRate, describeMetric } from '../dist/metrics/index.mjs';
import { TARGETS_BRAIN_PATH, targetsFromText, targetFor, periodBounds, resolveTargetPeriod, targetsBrainTemplate, parseAmount } from '../dist/metrics/targets.mjs';
import { TOP_FILES } from '../dist/brain/markdown.mjs';
import * as core from '../dist/index.js';

const WR25 = winRate({ won: 10, lost: 25, no_decision: 5 }); // 10 / 40 = 25%

test('the worked example: $400k left, 25% win rate, $1.2M open → $1.6M required, $400k gap', () => {
  const r = pipelineCoverage({ target_usd: 400_000, won_usd: 0, open_in_period_usd: 1_200_000, win_rate: WR25 });
  assert.equal(r.status, 'ok');
  assert.equal(r.remaining_target_usd, 400_000);
  assert.equal(r.required_pipeline_usd, 1_600_000);
  assert.equal(r.open_pipeline_usd, 1_200_000);
  assert.equal(r.pipeline_gap_usd, 400_000);
  assert.equal(r.coverage_x, 3);
  assert.equal(r.needed_coverage_x, 4);
  assert.equal(r.win_rate_used.key, 'win_rate');
  assert.equal(r.win_rate_used.value_pct, 25);
  assert.equal(r.win_rate_used.no_decision_counts_as_loss, true);
  assert.match(r.definition, /remaining target/i);
});

test('the same inputs give the same answer on every run', () => {
  const a = pipelineCoverage({ target_usd: 400_000, won_usd: 0, open_in_period_usd: 1_200_000, win_rate: WR25 });
  const b = pipelineCoverage({ target_usd: 400_000, won_usd: 0, open_in_period_usd: 1_200_000, win_rate: WR25 });
  assert.deepEqual(a, b);
});

test('what is already won comes off the target first', () => {
  const r = pipelineCoverage({ target_usd: 500_000, won_usd: 100_000, open_in_period_usd: 1_200_000, win_rate: WR25 });
  assert.equal(r.remaining_target_usd, 400_000);
  assert.equal(r.required_pipeline_usd, 1_600_000);
});

test('no target: ask for one, never guess it', () => {
  const r = pipelineCoverage({ target_usd: null, open_in_period_usd: 1_200_000, win_rate: WR25 });
  assert.equal(r.status, 'no_target');
  assert.equal(r.required_pipeline_usd, null);
  assert.equal(r.pipeline_gap_usd, null);
  assert.match(r.ask, /target/i);
  assert.match(r.ask, /TARGETS\.md/);
});

test('target already hit: no gap, nothing required', () => {
  const r = pipelineCoverage({ target_usd: 400_000, won_usd: 450_000, open_in_period_usd: 0, win_rate: WR25 });
  assert.equal(r.status, 'target_hit');
  assert.equal(r.remaining_target_usd, 0);
  assert.equal(r.pipeline_gap_usd, 0);
});

test('more open than required: the gap is 0, never negative', () => {
  const r = pipelineCoverage({ target_usd: 400_000, open_in_period_usd: 2_000_000, win_rate: WR25 });
  assert.equal(r.pipeline_gap_usd, 0);
  assert.equal(r.coverage_x, 5);
});

test('nothing closed yet: coverage still shows, required waits for a win rate', () => {
  const r = pipelineCoverage({ target_usd: 400_000, open_in_period_usd: 1_200_000, win_rate: winRate({}) });
  assert.equal(r.status, 'no_win_rate');
  assert.equal(r.coverage_x, 3);
  assert.equal(r.required_pipeline_usd, null);
  assert.equal(r.needed_coverage_x, null);
});

test('few closed deals: the count is shown and the rate called unstable', () => {
  const r = pipelineCoverage({ target_usd: 400_000, open_in_period_usd: 1_200_000, win_rate: winRate({ won: 2, lost: 6 }) });
  assert.equal(r.status, 'ok');
  assert.equal(r.win_rate_used.closed_deals, 8);
  assert.ok(r.caveats.some(c => /8 closed deals/.test(c) && /unstable/i.test(c)));
});

test('no-decision deals left out of the win rate: said, because coverage then looks better than it is', () => {
  const wr = winRate({ won: 10, lost: 20, no_decision: 10 }, { no_decision_counts_as_loss: false });
  const r = pipelineCoverage({ target_usd: 400_000, open_in_period_usd: 1_200_000, win_rate: wr });
  assert.equal(r.win_rate_used.no_decision_counts_as_loss, false);
  assert.ok(r.caveats.some(c => /no decision/i.test(c) && /left out/i.test(c)));
});

test('judged against the company\'s own need, not a fixed 3x', () => {
  const r = pipelineCoverage({ target_usd: 100_000, open_in_period_usd: 300_000, win_rate: winRate({ won: 1, lost: 1 }) });
  assert.equal(r.coverage_x, 3);
  assert.equal(r.needed_coverage_x, 2);
  assert.equal(r.pipeline_gap_usd, 0);
  assert.doesNotMatch(r.definition, /\b3x\b/);
});

test('registry entries for each number, all computed by pipelineCoverage', () => {
  for (const k of ['remaining_target', 'required_pipeline', 'pipeline_coverage', 'pipeline_gap']) {
    assert.equal(METRICS[k]?.compute, 'pipelineCoverage', k);
    assert.ok(describeMetric(k), k);
  }
});

// ── brain/TARGETS.md ──

const FILE = `---
title: Targets
currency: USD
---

# Targets

| Period | New business target | Confirmed |
| --- | --- | --- |
| 2027-Q1 | $400,000 | 2026-12-11 |
| 2027-Q2 | 450k | 2026-12-11 |
| 2027-02 | 1.2M |  |
| next year | 9 |  |
`;

test('targets read from the table, amounts in any common form', () => {
  const t = targetsFromText(FILE);
  assert.equal(t.currency, 'USD');
  assert.deepEqual(t.periods.map(p => [p.period, p.target_usd, p.confirmed_on]), [
    ['2027-Q1', 400_000, '2026-12-11'], ['2027-Q2', 450_000, '2026-12-11'], ['2027-02', 1_200_000, null],
  ]);
  assert.equal(targetFor(t, '2027-Q1').target_usd, 400_000);
  assert.equal(targetFor(t, '2027-Q3'), null);
  assert.equal(parseAmount('$1,250,000'), 1_250_000);
  assert.equal(parseAmount('abc'), null);
});

test('no file, or an empty one: no targets, never an error', () => {
  assert.deepEqual(targetsFromText(null).periods, []);
  assert.deepEqual(targetsFromText('').periods, []);
});

test('period ids: calendar quarters and months', () => {
  assert.deepEqual(periodBounds('2027-Q1'), { start: '2027-01-01T00:00:00.000Z', end: '2027-03-31T23:59:59.999Z' });
  assert.deepEqual(periodBounds('2027-02'), { start: '2027-02-01T00:00:00.000Z', end: '2027-02-28T23:59:59.999Z' });
  assert.equal(periodBounds('Q1'), null);
});

test('this and next quarter or month resolve from today', () => {
  const now = Date.parse('2026-12-11T12:00:00Z');
  assert.equal(resolveTargetPeriod('this_quarter', now), '2026-Q4');
  assert.equal(resolveTargetPeriod('next_quarter', now), '2027-Q1');
  assert.equal(resolveTargetPeriod('this_month', now), '2026-12');
  assert.equal(resolveTargetPeriod('next_month', now), '2027-01');
  assert.equal(resolveTargetPeriod('2027-Q2', now), '2027-Q2');
  assert.equal(resolveTargetPeriod('nonsense', now), null);
});

test('the file is a top file of the Brain, and has a template with no invented target', () => {
  assert.ok(TOP_FILES.some(f => f.path === TARGETS_BRAIN_PATH));
  const tpl = targetsBrainTemplate();
  assert.deepEqual(targetsFromText(tpl).periods, []);
  assert.match(tpl, /\| Period \| New business target \| Confirmed \|/);
});

test('exported from the package root', () => {
  assert.equal(typeof core.pipelineCoverage, 'function');
  assert.equal(core.TARGETS_BRAIN_PATH, 'brain/TARGETS.md');
});

test('GET-1937: 0% win rate across 25 losses reports 0% win rate instead of "No deal has closed yet"', () => {
  const wr = winRate({ won: 0, lost: 25, no_decision: 0 });
  const r = pipelineCoverage({ target_usd: 400_000, open_in_period_usd: 800_000, win_rate: wr });
  assert.equal(r.status, 'no_win_rate');
  assert.ok(r.caveats.some(c => /0% across 25 closed deals/.test(c)));
  assert.ok(!r.caveats.some(c => /No deal has closed yet/.test(c)));
});

test('GET-1937: stageConversion treats "No decision" and explicit raw.status="lost" as terminal outcomes, never advancement', () => {
  const obs = [
    { entity_id: 'd1', value: 'Discovery', observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'd1', value: 'No decision', observed_at: '2026-01-10T00:00:00Z' },
    { entity_id: 'd2', value: 'Discovery', observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'd2', value: 'Parked by buyer', raw: { status: 'lost' }, observed_at: '2026-01-12T00:00:00Z' },
    { entity_id: 'd3', value: 'Discovery', observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'd3', value: 'Proposal', observed_at: '2026-01-15T00:00:00Z' },
  ];
  const res = core.stageConversion(obs);
  const disc = res.rows.find(r => r.stage === 'Discovery');
  assert.equal(disc.entered, 3);
  assert.equal(disc.advanced, 1);
  assert.ok(!res.rows.some(r => r.stage === 'No decision' || r.stage === 'Parked by buyer'));
});

test('GET-1937: one lost deal at Proposal does not strip Proposal from other open deals on the ladder', () => {
  const obs = [
    { entity_id: 'd1', value: 'Discovery', raw: { status: 'open' }, observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'd1', value: 'Proposal', raw: { status: 'open' }, observed_at: '2026-01-10T00:00:00Z' },
    { entity_id: 'd2', value: 'Discovery', raw: { status: 'open' }, observed_at: '2026-01-02T00:00:00Z' },
    { entity_id: 'd2', value: 'Proposal', raw: { status: 'open' }, observed_at: '2026-01-11T00:00:00Z' },
    { entity_id: 'd3', value: 'Discovery', raw: { status: 'open' }, observed_at: '2026-01-03T00:00:00Z' },
    { entity_id: 'd3', value: 'Proposal', raw: { status: 'lost' }, observed_at: '2026-01-12T00:00:00Z' },
  ];
  const res = core.stageConversion(obs);
  const disc = res.rows.find(r => r.stage === 'Discovery');
  const prop = res.rows.find(r => r.stage === 'Proposal');
  assert.ok(prop, 'Proposal stays on the ladder for active deals');
  assert.equal(disc.entered, 3);
  assert.equal(disc.advanced, 2, 'the two open Discovery -> Proposal walks advance; the lost one does not');
  assert.equal(prop.entered, 2);
});

test('GET-1937: same-stage open -> won transition advances Proposal, and explicitly open stages stay on the ladder', () => {
  const obs = [
    { entity_id: 'd1', value: 'Discovery', raw: { status: 'open' }, observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'd1', value: 'Proposal', raw: { status: 'open' }, observed_at: '2026-01-05T00:00:00Z' },
    { entity_id: 'd1', value: 'Proposal', raw: { status: 'won' }, observed_at: '2026-01-10T00:00:00Z' },
    { entity_id: 'd2', value: 'Discovery', raw: { status: 'open' }, observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'd2', value: 'Dead-letter Review', raw: { status: 'open' }, observed_at: '2026-01-06T00:00:00Z' },
    { entity_id: 'd2', value: 'Closed Won', raw: { status: 'won' }, observed_at: '2026-01-12T00:00:00Z' },
  ];
  const res = core.stageConversion(obs);
  const prop = res.rows.find(r => r.stage === 'Proposal');
  assert.equal(prop.entered, 1);
  assert.equal(prop.advanced, 1, 'Proposal (open) -> Proposal (won) counts as advancing through Proposal');
  const openNamed = res.rows.find(r => r.stage === 'Dead-letter Review');
  assert.ok(openNamed, 'explicitly open stage stays on the ladder even if its label matches terminal words');
  assert.equal(openNamed.entered, 1);
  assert.equal(openNamed.advanced, 1);

  // Eight deals moving open -> won on the same stage label must count as moved (moved === 8)
  const sameStageObs = Array.from({ length: 8 }, (_, idx) => [
    { entity_id: `s${idx}`, value: 'Proposal', raw: { status: 'open' }, observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: `s${idx}`, value: 'Proposal', raw: { status: 'won' }, observed_at: '2026-01-10T00:00:00Z' },
  ]).flat();
  const sameRes = core.stageConversion(sameStageObs);
  assert.equal(sameRes.moved, 8, 'same-stage status transitions count as movement');
  assert.equal(sameRes.rows[0].entered, 8);
  assert.equal(sameRes.rows[0].advanced, 8);

  // Missing status followed by explicit open on the same stage is NOT movement
  const resyncOpen = core.stageConversion([
    { entity_id: 'r1', value: 'Proposal', observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'r1', value: 'Proposal', raw: { status: 'open' }, observed_at: '2026-01-05T00:00:00Z' },
  ]);
  assert.equal(resyncOpen.moved, 0, 'resyncing Proposal with explicit open status is not a move');

  // Repeated Closed Won changing from missing status -> explicit won is NOT movement
  const resyncWon = core.stageConversion([
    { entity_id: 'w1', value: 'Closed Won', observed_at: '2026-01-01T00:00:00Z' },
    { entity_id: 'w1', value: 'Closed Won', raw: { status: 'won' }, observed_at: '2026-01-05T00:00:00Z' },
  ]);
  assert.equal(resyncWon.moved, 0, 'normalizing inferred won -> explicit won on Closed Won is not movement');

  // Terminal observations at Proposal (5 Proposal-only losses) must NEVER distort Proposal's rank below Discovery
  const rankedObs = [
    ...['a1', 'a2', 'a3'].flatMap((id) => [
      { entity_id: id, value: 'Discovery', raw: { status: 'open' }, observed_at: '2026-01-01T00:00:00Z' },
      { entity_id: id, value: 'Proposal', raw: { status: 'open' }, observed_at: '2026-01-10T00:00:00Z' },
    ]),
    ...['l1', 'l2', 'l3', 'l4', 'l5'].map((id) => ({
      entity_id: id, value: 'Proposal', raw: { status: 'lost' }, observed_at: '2026-01-05T00:00:00Z',
    })),
  ];
  const rankedRes = core.stageConversion(rankedObs);
  const discRow = rankedRes.rows.find(r => r.stage === 'Discovery');
  assert.equal(discRow.entered, 3);
  assert.equal(discRow.advanced, 3, 'all 3 Discovery -> Proposal active deals advance (100%, never distorted to 0% by Proposal-only losses)');
  assert.equal(discRow.conversion_pct, 100);
});

test('GET-1937: loadOpenedDealOutcomes orders deterministically by outcome_key + closed_at across 1,001 tied rows', async () => {
  const allRows = Array.from({ length: 1001 }, (_, i) => ({
    entity_id: 'co-1',
    deal_id: `deal-${String(i).padStart(4, '0')}`,
    outcome_key: `deal-${String(i).padStart(4, '0')}`,
    outcome: 'won',
    opened_at: '2026-10-01T00:00:00.000Z',
    closed_at: '2026-11-01T00:00:00.000Z',
    value_usd: 100,
    country: 'US',
  }));
  const orderCols = [];
  const fakeDb = {
    from: () => {
      const q = {
        select: () => q, eq: () => q, gte: () => q, or: () => q,
        order(col) { orderCols.push(col); return q; },
        range: async (a, b) => ({ data: allRows.slice(a, b + 1), error: null }),
      };
      return q;
    },
  };
  const out = await core.loadOpenedDealOutcomes(fakeDb, 'ws-1', { fromIso: '2026-09-01T00:00:00.000Z' });
  assert.equal(out.length, 1001, 'every tied outcome across the 1,000-row page boundary returned once');
  assert.equal(new Set(out.map(r => r.outcome_key)).size, 1001);
  assert.ok(orderCols.includes('outcome_key') && orderCols.includes('closed_at'));
});
