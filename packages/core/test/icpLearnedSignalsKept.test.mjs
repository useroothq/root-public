// GET-1819: what the ICP learner is allowed to learn from, and what survives saving the ICP again.
//
// 1. Fields the outcome writes (a HubSpot lifecycle stage that turns to customer on a win, the stage an
//    account summary was written at, the won or lost amount on the company) are never features.
// 2. A signal the learner shipped is marked learned (added_in), and saving the written ICP, which
//    replaces the seed signals, keeps it.
//
// Run: pnpm --filter @useroothq/core build && node --test packages/core/test/icpLearnedSignalsKept.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isNonFeatureProp, discoverSignals } from '../dist/features/index.js';
import { upsertSignal, seedSignals, markSignalsLearned, logScorecardRun, listSignals } from '../dist/index.js';
import { memDb } from './helpers/memDb.mjs';

const WS = '00000000-0000-4000-8000-000000000001';

test('fields the outcome writes are never ICP features; real firmographics and how the deal was worked still are', () => {
  for (const p of ['lifecycle_stage', 'lifecyclestage', 'summary_stage', 'memory_summary', 'won_deal_value', 'lost_deal_value',
    'pipeline_stage', 'deal_stage', 'deal.stage', 'deal_amount', 'hs_lead_status', 'is_customer', 'closed_won', 'disposition']) {
    assert.equal(isNonFeatureProp(p), true, p);
  }
  for (const p of ['industry', 'size_band', 'funding_stage', 'country', 'pipe.meetings_band', 'pipe.lead_source', 'signal.hiring', 'tech_stack']) {
    assert.equal(isNonFeatureProp(p), false, p);
  }
});

test('a lifecycle stage that separates won from lost perfectly is not learned; a real trait is', () => {
  // Harborline's cohort: every won account reads customer, every lost one opportunity, because HubSpot
  // set it at close. Size separates them too, imperfectly.
  const ep = (won, i) => ({
    disposition: won ? 'won' : 'lost',
    features: { lifecycle_stage: won ? 'customer' : 'opportunity', summary_stage: won ? 'client' : 'demo', size_band: won || i % 4 === 0 ? '201-1000' : '11-50' },
  });
  const episodes = [...Array.from({ length: 6 }, (_, i) => ep(true, i)), ...Array.from({ length: 14 }, (_, i) => ep(false, i))];
  const features = discoverSignals(episodes, []).map(p => p.signal?.rule?.feature);
  assert.ok(!features.includes('lifecycle_stage'), `learned ${features}`);
  assert.ok(!features.includes('summary_stage'), `learned ${features}`);
  assert.ok(features.includes('size_band'), `expected size_band in ${features}`);
});

test('a learned signal survives saving the ICP again; seed signals are replaced', async () => {
  const db = memDb({ scorecard_signals: [], scorecard_runs: [] });
  // The written ICP's criteria (seed).
  await seedSignals(db, WS, [{ key: 'series_b', label: 'Series B or later', weight: 6, rule: { feature: 'funding_stage', op: 'in', value: ['series_b', 'series_c'] } }]);
  for (const r of db.tables.scorecard_signals) r.manual ??= false;
  // The closed deals taught one more, under a run.
  const runId = await logScorecardRun(db, WS, { steps: 1, note: 'closed deals (lift)' });
  await upsertSignal(db, WS, { key: 'win_cs_team_10', label: 'CS team of 10 or more', weight: 6, rule: { feature: 'cs_team_band', op: '==', value: '10+' }, added_in: runId });
  for (const r of db.tables.scorecard_signals) r.manual ??= false;
  // The nightly loop recalibrates it without naming a run: it stays learned.
  await upsertSignal(db, WS, { key: 'win_cs_team_10', label: 'CS team of 10 or more', weight: 8, rule: { feature: 'cs_team_band', op: '==', value: '10+' } });
  assert.equal(db.tables.scorecard_signals.find(s => s.key === 'win_cs_team_10').added_in, runId);

  // Saving the ICP again re-seeds: the old seed goes, the learned signal stays.
  await seedSignals(db, WS, [{ key: 'size_200_1000', label: '200 to 1,000 employees', weight: 6, rule: { feature: 'size_band', op: '==', value: '201-1000' } }]);
  const keys = (await listSignals(db, WS)).map(s => s.key).sort();
  assert.deepEqual(keys, ['size_200_1000', 'win_cs_team_10']);
});

test('the nightly loop marks what it shipped as learned, leaving other runs and hand-added signals alone', async () => {
  const db = memDb({ scorecard_signals: [
    { workspace_id: WS, key: 'new_one', added_in: null, manual: false },
    { workspace_id: WS, key: 'older', added_in: 'run-0', manual: false },
    { workspace_id: WS, key: 'by_hand', added_in: null, manual: true },
    { workspace_id: WS, key: 'seed', added_in: null, manual: false },
  ] });
  await markSignalsLearned(db, WS, 'run-1', ['new_one', 'older', 'by_hand']);
  const by = Object.fromEntries(db.tables.scorecard_signals.map(s => [s.key, s.added_in]));
  assert.deepEqual(by, { new_one: 'run-1', older: 'run-0', by_hand: null, seed: null });
  await markSignalsLearned(db, WS, null, ['seed']);   // no run logged: nothing changes
  assert.equal(db.tables.scorecard_signals.find(s => s.key === 'seed').added_in, null);
});
