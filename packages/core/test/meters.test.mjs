// The two meters (GET-1446): usage in dollars at list price, data credits, the ledger that
// rolls each grant over for one month, and the pause when a meter runs out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  USAGE_MARKUP, CREDIT_TOPUP_USD, USAGE_TOPUP_STEP_USD, CREDIT_TOPUP_STEP, CREDIT_COSTS,
  usageUsdFromCost, usageCategory, isBillableUsageRow, runLedger, periodWindows, planGrants,
  topupExpiresAt, meterState, parseTopup, topupPriceCents, estimateRunUsageUsd, runCapUsd,
  withUsageTag, usageTag, enrichmentCredits,
} from '../src/meters.mjs';

test('usage is model cost at 5x, and a subscription run costs nothing', () => {
  assert.equal(USAGE_MARKUP, 5);
  assert.equal(usageUsdFromCost(0.2), 1);
  assert.equal(usageUsdFromCost('0.01'), 0.05);
  assert.equal(usageUsdFromCost(-1), 0);
  // The model door writes a person's own-plan call as model 'own-model', cost 0.
  assert.equal(isBillableUsageRow({ model: 'own-model', cost_usd: 0.3, feature: 'meeting-signals-extract' }), false);
  assert.equal(isBillableUsageRow({ model: 'kimi-k2', cost_usd: 0, feature: 'meeting-signals-extract' }), false);
  assert.equal(isBillableUsageRow({ model: 'kimi-k2', cost_usd: 0.01, feature: 'meeting-signals-extract' }), true);
  // Our own telemetry is never the customer's.
  assert.equal(isBillableUsageRow({ model: 'claude-haiku', cost_usd: 0.01, feature: 'home-agent-classify' }), false);
  // The first GTM Brain research is on us (GET-1454): logged with its cost, never charged.
  assert.equal(isBillableUsageRow({ model: 'kimi-k2', cost_usd: 0.05, feature: 'on-us:brain-setup:company' }), false);
  assert.equal(isBillableUsageRow({ model: 'kimi-k2', cost_usd: 0.05, feature: 'brain-setup:company' }), true);
});

test('each model call lands in one of the five usage categories', () => {
  assert.equal(usageCategory('meeting-signals-extract', null), 'reading');
  assert.equal(usageCategory('gmail-thread-commitments', null), 'reading');
  assert.equal(usageCategory('backfill-claim-context', null), 'backfill');
  assert.equal(usageCategory('meeting-signals-extract', 'backfill:job-1'), 'backfill');
  assert.equal(usageCategory('automation-handoff', 'automation-run:abc:step:1'), 'workflows');
  assert.equal(usageCategory('revbox-run', null), 'workflows');
  assert.equal(usageCategory('anything', 'automation-run:abc'), 'workflows');
  assert.equal(usageCategory('brain-match', null), 'brain');
  assert.equal(usageCategory('scorecard-seed-translate', null), 'brain');
  assert.equal(usageCategory('website-signals', null), 'signals');
  assert.equal(usageCategory('signal-research', null), 'signals');
});

test('a usage tag set around a run reaches the call that does not name its own request', async () => {
  assert.equal(usageTag(), null);
  const seen = await withUsageTag('backfill:job-9', async () => {
    await new Promise((r) => setTimeout(r, 1));
    return usageTag();
  });
  assert.equal(seen, 'backfill:job-9');
  assert.equal(usageTag(), null);
});

const D = (s) => new Date(s).getTime();

test('period windows step a month from the anchor, current last', () => {
  const w = periodWindows('2026-09-15T00:00:00.000Z', D('2026-11-20T00:00:00Z'), 2);
  assert.deepEqual(w.map((p) => p.start.slice(0, 10)), ['2026-09-15', '2026-10-15', '2026-11-15']);
  assert.equal(w.at(-1).end.slice(0, 10), '2026-12-15');
  // No anchor: calendar months.
  const c = periodWindows(null, D('2026-11-20T00:00:00Z'), 1);
  assert.deepEqual(c.map((p) => p.start.slice(0, 10)), ['2026-10-01', '2026-11-01']);
});

test('the plan grant of each period lives one month past its period (one-month rollover)', () => {
  const windows = periodWindows('2026-09-15T00:00:00Z', D('2026-11-20T00:00:00Z'), 2);
  const g = planGrants(20, windows);
  assert.equal(g.length, 3);
  assert.equal(g[1].at.slice(0, 10), '2026-10-15');
  assert.equal(g[1].expiresAt.slice(0, 10), '2026-12-15');
  assert.equal(g[2].expiresAt.slice(0, 10), '2027-01-15');
  assert.deepEqual(planGrants(null, windows), []);
  // A plan that began in October has no September grant.
  assert.deepEqual(planGrants(20, windows, '2026-10-20T00:00:00Z').map((x) => x.at.slice(0, 10)), ['2026-10-15', '2026-11-15']);
});

test('ledger: unused balance rolls over one month, then expires', () => {
  const windows = periodWindows('2026-09-01T00:00:00Z', D('2026-11-10T00:00:00Z'), 2);
  const grants = planGrants(20, windows);  // Sep, Oct, Nov
  // Spent 5 in September, nothing in October.
  const spends = [{ at: '2026-09-10T00:00:00Z', amount: 5 }];
  const r = runLedger(grants, spends, D('2026-11-10T00:00:00Z'));
  // September's 15 left expired on Nov 1. October's 20 rolls into November, plus November's 20.
  assert.equal(r.remaining, 40);
  assert.equal(r.expired, 15);
  // What expires first: October's grant, on Dec 1.
  assert.equal(r.expiresAt.slice(0, 10), '2026-12-01');
});

test('ledger: spend draws the grant that expires first', () => {
  const windows = periodWindows('2026-10-01T00:00:00Z', D('2026-11-10T00:00:00Z'), 1);
  const grants = planGrants(20, windows); // Oct (expires Dec 1), Nov (expires Jan 1)
  const r = runLedger(grants, [{ at: '2026-11-05T00:00:00Z', amount: 25 }], D('2026-11-10T00:00:00Z'));
  assert.equal(r.remaining, 15);
  // October's grant is gone; November's has 15 left.
  assert.equal(r.expiresAt.slice(0, 10), '2027-01-01');
});

test('ledger: running out is never a debt, the overrun is absorbed', () => {
  const grants = [{ amount: 10, at: '2026-11-01T00:00:00Z', expiresAt: '2026-12-01T00:00:00Z', source: 'trial' }];
  const r = runLedger(grants, [{ at: '2026-11-02T00:00:00Z', amount: 14 }], D('2026-11-03T00:00:00Z'));
  assert.equal(r.remaining, 0);
  assert.equal(r.unfunded, 4);
  // A top-up after the overrun is whole: the overrun is not taken out of it.
  const r2 = runLedger([...grants, { amount: 10, at: '2026-11-04T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z', source: 'topup' }],
    [{ at: '2026-11-02T00:00:00Z', amount: 14 }], D('2026-11-05T00:00:00Z'));
  assert.equal(r2.remaining, 10);
});

test('meter state: included, top-up, used this period, remaining, paused', () => {
  const now = D('2026-11-20T00:00:00Z');
  const windows = periodWindows('2026-11-01T00:00:00Z', now, 1);
  const s = meterState({
    included: 20,
    windows,
    since: '2026-11-01T00:00:00Z',
    topups: [{ amount: 10, at: '2026-11-10T00:00:00Z', expiresAt: '2027-01-01T00:00:00Z', source: 'topup' }],
    spends: [{ at: '2026-11-05T00:00:00Z', amount: 12 }, { at: '2026-11-12T00:00:00Z', amount: 18 }],
    now,
  });
  assert.equal(s.included, 20);
  assert.equal(s.topup, 10);
  assert.equal(s.used, 30);
  assert.equal(s.remaining, 0);
  assert.equal(s.paused, true);
  // An unlimited meter (Enterprise, self-host, billing off) never pauses.
  const u = meterState({ included: null, windows, topups: [], spends: [{ at: '2026-11-05T00:00:00Z', amount: 999 }], now });
  assert.equal(u.paused, false);
  assert.equal(u.remaining, null);
  assert.equal(u.unlimited, true);
});

test('meter state: the trial grant is its own, and ends with the trial', () => {
  const now = D('2026-11-20T00:00:00Z');
  const s = meterState({
    included: 0,
    windows: periodWindows(null, now, 0),
    trial: { amount: 10, at: '2026-11-15T00:00:00Z', expiresAt: '2026-11-22T00:00:00Z' },
    topups: [],
    spends: [{ at: '2026-11-16T00:00:00Z', amount: 3 }],
    now,
  });
  assert.equal(s.remaining, 7);
  assert.equal(s.paused, false);
  const after = meterState({
    included: 0, windows: periodWindows(null, D('2026-11-23T00:00:00Z'), 0),
    trial: { amount: 10, at: '2026-11-15T00:00:00Z', expiresAt: '2026-11-22T00:00:00Z' }, topups: [], spends: [], now: D('2026-11-23T00:00:00Z'),
  });
  assert.equal(after.remaining, 0);
  assert.equal(after.paused, true);
});

test('top-ups: usage in $10 steps at list, credits in 1,000 steps at $0.012', () => {
  assert.equal(CREDIT_TOPUP_USD, 0.012);
  assert.equal(USAGE_TOPUP_STEP_USD, 10);
  assert.equal(CREDIT_TOPUP_STEP, 1000);
  assert.deepEqual(parseTopup({ kind: 'usage', amount: 30 }), { kind: 'usage', amount: 30 });
  assert.equal(parseTopup({ kind: 'usage', amount: 25 }), null);
  assert.equal(parseTopup({ kind: 'usage', amount: 0 }), null);
  assert.deepEqual(parseTopup({ kind: 'credits', amount: '2000' }), { kind: 'credits', amount: 2000 });
  assert.equal(parseTopup({ kind: 'credits', amount: 1500 }), null);
  assert.equal(parseTopup({ kind: 'other', amount: 1000 }), null);
  assert.equal(parseTopup({ kind: 'credits', amount: 10_000_000 }), null);
  assert.equal(topupPriceCents({ kind: 'usage', amount: 30 }), 3000);
  assert.equal(topupPriceCents({ kind: 'credits', amount: 1000 }), 1200);
});

test('a top-up rolls over one month past the period it was bought in', () => {
  const windows = periodWindows('2026-11-01T00:00:00Z', D('2026-11-20T00:00:00Z'), 0);
  assert.equal(topupExpiresAt(windows, D('2026-11-20T00:00:00Z')).slice(0, 10), '2027-01-01');
});

test('data credit prices', () => {
  assert.equal(CREDIT_COSTS.work_email, 10);
  assert.equal(CREDIT_COSTS.phone, 75);
  assert.equal(CREDIT_COSTS.account_signals, 10);
  assert.equal(CREDIT_COSTS.research, 20);
  assert.equal(CREDIT_COSTS.deep_research, 50);
});

test('a workflow run estimate and its cap', () => {
  // Average of past runs at list price, else $0.25 per AI step.
  assert.equal(estimateRunUsageUsd({ pastRunCostsUsd: [0.01, 0.03], aiSteps: 2 }), 0.1);
  assert.equal(estimateRunUsageUsd({ pastRunCostsUsd: [], aiSteps: 2 }), 0.5);
  assert.equal(estimateRunUsageUsd({ pastRunCostsUsd: [], aiSteps: 0 }), 0);
  // The cap: what the workflow says, else five times the estimate, never under $2.
  assert.equal(runCapUsd({ capUsd: 2 }, 0.1), 2);
  assert.equal(runCapUsd({}, 1), 5);
  assert.equal(runCapUsd({}, 0.1), 2);
});

test('an enrichment costs what it found', () => {
  assert.equal(enrichmentCredits({ kind: 'person', fieldsAdded: ['email'] }), 10);
  assert.equal(enrichmentCredits({ kind: 'person', fieldsAdded: ['email', 'phone'] }), 85);
  assert.equal(enrichmentCredits({ kind: 'company', fieldsAdded: ['industry'] }), 20);
  assert.equal(enrichmentCredits({ kind: 'person', enriched: false }), 0);
});
