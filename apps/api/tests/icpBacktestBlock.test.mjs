// GET-1074: with a backtest, the ICP file's learned block reads like the ICP page: score accuracy
// (contact coverage controlled), win rate by tier, scoring criteria, disqualifiers, data coverage,
// recommendations. Business language, same words as the page.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderIcpBlock } from '../src/lib/icpModel.mjs';
import { icpProse, buildIcpPage } from '../src/lib/icpPage.mjs';

const backtest = (key, label, controlled) => ({
  ran_at: '2026-10-29T04:30:00Z',
  result: {
    coverage: { won: { total: 120, scored: 110 }, lost: { total: 400, scored: 380 } },
    tiers: [
      { tier: 'tier_1', label: 'Tier 1', won: 10, lost: 30, rate: 0.25 },
      { tier: 'tier_2', label: 'Tier 2', won: 60, lost: 150, rate: 0.286 },
      { tier: 'tier_3', label: 'Tier 3', won: 40, lost: 190, rate: 0.174 },
      { tier: 'not_icp', label: 'Not ICP', won: 0, lost: 10, rate: 0 },
    ],
    strata: [],
    accuracy: { key, label, win_rate: 0.224, fit_rate: 0.28, rest_rate: 0.167, raw_ratio: 1.7, controlled_ratio: controlled, median_contacts: { won: 6, lost: 3 } },
    rules: [
      { key: 'title', label: 'Head of Sales title', weight: 10, feature: 'job_title', fired_won: 90, fired_lost: 300, lift: 1.4, controlled_lift: 1.0, impact: 'none' },
      { key: 'fin', label: 'Finance leader | ops', weight: 8, feature: 'job_title', fired_won: 12, fired_lost: 10, lift: 2.1, controlled_lift: 1.6, impact: 'positive' },
      { key: 'b2b', label: 'B2B software', weight: 10, feature: 'keywords', fired_won: 0, fired_lost: 0, lift: null, controlled_lift: null, impact: 'no_data' },
    ],
    disqualifiers: [{ key: 'cold', label: 'Cold-calling agency', feature: 'exclusion.cold_calling', capped: 0, won: 0, status: 'no_data' }],
    data_coverage: [{ key: 'job_title', label: 'Contact job title', share: 0.82 }, { key: 'keywords', label: 'Company keywords', share: 0 }],
    recommendations: [{ text: 'Capture company keywords in account research', meta: '1 criteria unlocked' }],
    period: { from: '2020-05-21T00:00:00Z', to: '2026-10-22T00:00:00Z' },
    deals: [],
  },
});
const model = (bt) => ({ has_model: true, has_outcomes: true, signals: [], calibration: { gap: 0.2, won: 3, lost: 9 }, backtest: bt, quality: null });

test('the block reads like the page when a backtest exists', () => {
  const block = renderIcpBlock(model(backtest('not_validated', 'Not validated', 1.0)), { syncedAt: '2026-10-29T05:00:00Z' });
  const order = ['Score accuracy: Not validated', 'Win rate by tier', 'Scoring criteria', 'Disqualifiers', 'Data coverage', 'Recommendations'];
  const at = order.map(h => block.indexOf(h));
  assert.ok(at.every((p, i) => p > 0 && (i === 0 || p > at[i - 1])), `order: ${at}`);
  assert.match(block, /Deals analyzed: 490 since 2020 · win rate 22\.4%/);
  assert.match(block, /ICP win rate 28% vs 16\.7% non-ICP \(1\.7×\); 1× at equal contact coverage/);
  assert.match(block, /For agents: treat the tier as a hint\. Research the account before you route on it\./);
  assert.match(block, /\| Tier 2 \| 210 \| 28\.6% \| 60 \/ 150 \|/);
  assert.match(block, /\| Finance leader \\\| ops \| \+8 \| 22 \| Positive · 1\.6× \|/);
  assert.match(block, /\| B2B software \| \+10 \| – \| No data \|/);
  assert.match(block, /\| Cold-calling agency `exclusion\.cold_calling` \| – \| No data \|/);
  assert.match(block, /- Contact job title 82% · Company keywords 0%/);
  assert.match(block, /- Capture company keywords in account research \(1 criteria unlocked\)/);
  assert.doesNotMatch(block, /Calibration gap|How good is this score/);
});

test('a validated score tells agents to route on the tier', () => {
  const block = renderIcpBlock(model(backtest('validated', 'Validated', 2.1)), {});
  assert.match(block, /Score accuracy: Validated/);
  assert.match(block, /For agents: route on the tier\./);
});

test('the page takes the learned block out of the prose', () => {
  const body = '# ICP\n\nB2B software.\n\n<!-- root:icp start -->\n## learned\n<!-- root:icp end -->\n\nNot a fit: agencies.\n';
  assert.equal(icpProse(body), '# ICP\n\nB2B software.\n\nNot a fit: agencies.');
  const page = buildIcpPage({ file: { id: 'f1', body, updated_at: 'x' }, latest: null, backtest: backtest('weak', 'Weak', 1.3) });
  assert.equal(page.file.prose, '# ICP\n\nB2B software.\n\nNot a fit: agencies.');
  assert.equal(page.backtest.accuracy.label, 'Weak');
  assert.equal(page.backtest.ran_at, '2026-10-29T04:30:00Z');
});

test('a capped ratio reads as 10× or more', () => {
  const bt = backtest('validated', 'Validated', 10);
  bt.result.accuracy.raw_ratio = 10;
  assert.match(renderIcpBlock(model(bt), {}), /\(10×\+\); 10×\+ at equal contact coverage/);
});

test('a restricted member sees only the closed deals on accounts they may see', () => {
  const bt = backtest('weak', 'Weak', 1.3);
  bt.result.deals = [{ id: 'd1', entity_id: 'a1' }, { id: 'd2', entity_id: 'a2' }];
  const page = buildIcpPage({ file: null, latest: null, backtest: bt, visible: { unrestricted: false, ids: new Set(['a2']) } });
  assert.deepEqual(page.backtest.deals.map(d => d.id), ['d2']);
  assert.equal(page.backtest.accuracy.label, 'Weak');
});

test('the ICP prose drops YAML front matter', () => {
  const body = '---\ntitle: "ICP Scoring File"\nkind: playbook\n---\n\n# Root ICP\n\nB2B software.\n';
  assert.equal(icpProse(body), '# Root ICP\n\nB2B software.');
});
