// GET-1680: evidence per ICP criterion. The model sums won revenue per criterion, each criterion carries
// its decided-deal win rate and won revenue share from the metrics registry, and the call it leads to.
//
// Run: (cd packages/core && npx tsc) && node --test packages/core/test/icpEvidence.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wonRevenueShare, customerRetention, METRICS, describeMetric } from '../dist/metrics/index.mjs';
import { computeIcpModel } from '../dist/services/icpModel.mjs';
import { icpCriteria, icpProposals } from '../dist/brain/index.mjs';

test('won revenue share: a group\'s won value over all won value, one decimal, null with nothing won', () => {
  const r = wonRevenueShare({ part_usd: 30000, total_usd: 90000 });
  assert.equal(r.value_pct, 33.3);
  assert.equal(r.share, 1 / 3);
  assert.match(r.definition, /won/i);
  assert.equal(wonRevenueShare({ part_usd: 0, total_usd: 0 }).value_pct, null);
  assert.equal(METRICS.won_revenue_share.compute, 'wonRevenueShare');
  assert.match(describeMetric('won_revenue_share'), /won/i);
});

// A chainable supabase stand-in: every call returns the builder; awaiting it gives the table's rows.
function fakeDb(tables) {
  return {
    from(name) {
      const rows = tables[name] ?? [];
      const b = new Proxy({}, {
        get(_t, k) {
          if (k === 'then') return (res) => res({ data: rows, error: null });
          return () => b;
        },
      });
      return b;
    },
  };
}

test('the ICP model sums won revenue per criterion and in total', async () => {
  const signals = [
    { key: 'saas', label: 'Vertical SaaS', weight: 20, active: true, rule: { feature: 'industry', op: '==', value: 'saas' } },
    { key: 'agency', label: 'Agency', weight: -10, active: true, rule: { feature: 'industry', op: '==', value: 'agency' } },
  ];
  const pred = (industry, disposition, revenue = null) => ({
    resolved_at: '2026-11-01T00:00:00Z', predicted_at: '2026-10-01T00:00:00Z', predicted_value: { score: 60 },
    outcome_value: { disposition, score: disposition === 'won' ? 1 : 0, revenue },
    feature_snapshot: { industry: { value: industry } },
  });
  const predictions = [
    pred('saas', 'won', 40000), pred('saas', 'won', 20000), pred('saas', 'lost'),
    pred('agency', 'won', 5000), pred('agency', 'lost'), pred('agency', 'lost'),
  ];
  const m = await computeIcpModel(fakeDb({ scorecard_signals: signals, predictions, icp_backtests: [] }), 'ws');
  const by = Object.fromEntries(m.signals.map(s => [s.key, s]));
  assert.equal(by.saas.won_usd, 60000);
  assert.equal(by.agency.won_usd, 5000);
  assert.equal(m.calibration.won_usd, 65000);
});

test('each criterion carries its win rate (decided deals), won revenue and its share of won revenue', () => {
  const rows = icpCriteria([
    { label: 'Vertical SaaS', weight: 20, fires: 10, hits: 7, lift: 2, won_usd: 70000 },
    { label: 'No revenue known', weight: 10, fires: 6, hits: 3, lift: 1.1 },
  ], { totalWonUsd: 100000 });
  const by = Object.fromEntries(rows.map(r => [r.label, r]));
  assert.equal(by['Vertical SaaS'].win_rate_pct, 70);
  assert.equal(by['Vertical SaaS'].won_usd, 70000);
  assert.equal(by['Vertical SaaS'].won_revenue_share_pct, 70);
  assert.equal(by['No revenue known'].won_usd, null);
  assert.equal(by['No revenue known'].won_revenue_share_pct, null);
});

test('each criterion says what to change: raise or lower a weight, drop it, add it, or make it a hard disqualifier', () => {
  const rows = icpCriteria([
    { label: 'Vertical SaaS', weight: 30, fires: 10, hits: 8, lift: 2.5 },          // confirmed, already weighted high
    { label: 'On HubSpot', weight: 5, fires: 12, hits: 9, lift: 2.2 },              // confirmed, under-weighted
    { label: '5-20 employees', weight: 20, fires: 10, hits: 3, lift: 0.7 },         // contradicted, still wins some
    { label: 'Sales-led', weight: 15, fires: 10, hits: 1, lift: 0.3 },              // contradicted hard
    { label: 'Fintech', weight: 0, rule: { disqualify: true }, fires: 6, hits: 4, lift: 1.4 }, // excluded, but wins
    { label: 'Agencies', weight: -10, fires: 8, hits: 1, lift: 0.3 },               // penalised, losses concentrate
    { label: 'Has a RevOps owner', weight: 15, fires: 9, hits: 7, lift: 2.4, added_in: 'v3' },
    { label: 'B2C', weight: -10, fires: 6, hits: 0, lift: 0.2, added_in: 'v3' },
    { label: 'Mid-market', weight: 20, fires: 10, hits: 5, lift: 1.1 },             // holds
  ]);
  const ch = Object.fromEntries(rows.map(r => [r.label, r.change]));
  assert.deepEqual(ch, {
    'Vertical SaaS': 'keep', 'On HubSpot': 'raise_weight', '5-20 employees': 'lower_weight', 'Sales-led': 'drop',
    Fintech: 'drop', Agencies: 'make_disqualifier', 'Has a RevOps owner': 'add', B2C: 'add_disqualifier', 'Mid-market': 'keep',
  });
});

test('the nightly proposal groups the criteria by the change, with the evidence on every line', () => {
  const icp = { id: 'icp1', body: '# ICP\nSales-led SaaS on HubSpot. Agencies score lower.\n\n<!-- root:icp start -->\nlearned\n<!-- root:icp end -->' };
  const signals = [
    { label: 'Sales-led SaaS', weight: 20, fires: 10, hits: 1, lift: 0.3, won_usd: 5000 },
    { label: 'On HubSpot', weight: 5, fires: 12, hits: 9, lift: 2.2, won_usd: 90000 },
    { label: 'Agencies', weight: -10, fires: 8, hits: 1, lift: 0.3, won_usd: 2000 },
    { label: 'Has a RevOps owner', weight: 15, fires: 9, hits: 7, lift: 2.4, added_in: 'v3', won_usd: 60000 },
  ];
  const [p] = icpProposals({ icp, signals, outcomes: { won: 10, lost: 8 }, wonUsd: 100000 });
  const b = p.body;
  assert.match(b, /### Raise the weight\n\n- \*\*On HubSpot\*\* \(Must have\): won 9 of 12 decided deals \(75% win rate, 90% of won revenue\)\./);
  assert.match(b, /### Drop\n\n- \*\*Sales-led SaaS\*\*/);
  assert.match(b, /### Add\n\n- \*\*Has a RevOps owner\*\*/);
  assert.match(b, /### Make it a hard disqualifier\n\n- \*\*Agencies\*\*/);
  assert.match(p.reason, /^Raise 1 weight, drop 1 criterion, add 1 criterion, 1 hard disqualifier, from 18 closed deals$/);
});

test('a confirmed criterion is raised only when it sits well under what the ICP usually rewards', () => {
  const rows = icpCriteria([
    { label: 'A', weight: 18, fires: 10, hits: 8, lift: 2.5 },
    { label: 'B', weight: 20, fires: 10, hits: 5, lift: 1.1 },
    { label: 'C', weight: 6, fires: 10, hits: 8, lift: 2.5 },
  ]);
  const ch = Object.fromEntries(rows.map(r => [r.label, r.change]));
  assert.equal(ch.A, 'keep', 'close to the others: no nightly churn');
  assert.equal(ch.C, 'raise_weight');
});

test('one deal won through several scored contacts adds its revenue once, to the criterion and the total', async () => {
  const signals = [{ key: 'saas', label: 'Vertical SaaS', weight: 20, active: true, rule: { feature: 'industry', op: '==', value: 'saas' } }];
  const pred = (revenue, decided_at) => ({
    resolved_at: '2026-11-01T00:00:00Z', predicted_at: '2026-10-01T00:00:00Z', predicted_value: { score: 60 },
    outcome_value: { disposition: 'won', score: 1, revenue, decided_by: 'deal', decided_at },
    feature_snapshot: { industry: { value: 'saas' } },
  });
  // Three contacts at Harborline share one 40,000 deal; Fernpoint's 20,000 deal has one contact.
  const predictions = [pred(40000, '2026-10-20T00:00:00Z'), pred(40000, '2026-10-20T00:00:00Z'), pred(40000, '2026-10-20T00:00:00Z'), pred(20000, '2026-10-22T00:00:00Z')];
  const m = await computeIcpModel(fakeDb({ scorecard_signals: signals, predictions, icp_backtests: [] }), 'ws');
  assert.equal(m.signals[0].won_usd, 60000);
  assert.equal(m.calibration.won_usd, 60000);
});

test('a confirmed criterion inside the usual spread of weights is kept, not raised every night', () => {
  const rows = icpCriteria([
    { label: 'A', weight: 18, fires: 10, hits: 8, lift: 2.5 },
    { label: 'B', weight: 20, fires: 10, hits: 8, lift: 2.5 },
    { label: 'C', weight: 22, fires: 10, hits: 8, lift: 2.5 },
  ]);
  assert.deepEqual(rows.map(r => r.change), ['keep', 'keep', 'keep']);
  assert.deepEqual(icpProposals({ icp: { id: 'i', body: '# ICP\n\nA. B. C.' }, signals: [
    { label: 'A', weight: 18, fires: 10, hits: 8, lift: 2.5 }, { label: 'B', weight: 20, fires: 10, hits: 8, lift: 2.5 },
  ], outcomes: { won: 8, lost: 2 } }), []);
});

test('customer retention: customers that did not churn over customers, null with no customers', () => {
  const r = customerRetention({ customers: 6, churned: 2 });
  assert.equal(r.share, 4 / 6);
  assert.equal(r.value_pct, 66.7);
  assert.equal(customerRetention({ customers: 0, churned: 0 }).share, null);
  assert.equal(METRICS.customer_retention.compute, 'customerRetention');
  assert.match(describeMetric('customer_retention'), /churn/);
});
