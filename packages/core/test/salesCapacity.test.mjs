// GET-1930: sales capacity (brain/CAPACITY.md) — headcount, start dates, ramp and quota against target.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAPACITY_BRAIN_PATH,
  capacityFromText,
  capacityBrainTemplate,
  salesCapacity,
  METRICS,
} from '../dist/metrics/index.mjs';
import { TOP_FILES } from '../dist/brain/markdown.mjs';
import * as core from '../dist/index.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');

// ── brain/CAPACITY.md parsing ──

test('capacityBrainTemplate starts empty with no invented reps', () => {
  const tpl = capacityBrainTemplate();
  assert.match(tpl, /title: Capacity/);
  assert.match(tpl, /\| Rep \| Role \| Start \| End \| Ramp \(months\) \| Quarterly quota \| Confirmed \|/);
  const parsed = capacityFromText(tpl);
  assert.equal(parsed.currency, 'USD');
  assert.deepEqual(parsed.reps, []);
});

test('capacityFromText parses dates, ramp formats, quotas, currency and skips headers', () => {
  const md = [
    '---',
    'title: Capacity',
    'currency: EUR',
    '---',
    '# Capacity',
    '| Rep | Role | Start | End | Ramp (months) | Quarterly quota | Confirmed |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| Dana Whitlow | AE | 2026-01-01 | - | 3 | $150,000 | 2026-12-10 |',
    '| Samira Patel | Enterprise AE | 2027-01 | 2027-06 | 3 months | 200k | 2026-12-12 |',
    '| Planned AE #1 | AE | 2027-04-01 | | 0 | 120000 | |',
    '| Bad Row | AE | 2027-01-01 | - | 3 | not-a-number | 2026-12-12 |',
  ].join('\n');

  const parsed = capacityFromText(md);
  assert.equal(parsed.currency, 'EUR');
  assert.equal(parsed.reps.length, 3);
  assert.deepEqual(parsed.reps[0], {
    name: 'Dana Whitlow', role: 'AE', start: '2026-01-01', end: null,
    ramp_months: 3, quarterly_quota_usd: 150000, confirmed_on: '2026-12-10',
  });
  assert.deepEqual(parsed.reps[1], {
    name: 'Samira Patel', role: 'Enterprise AE', start: '2027-01-01', end: '2027-06-30',
    ramp_months: 3, quarterly_quota_usd: 200000, confirmed_on: '2026-12-12',
  });
  assert.deepEqual(parsed.reps[2], {
    name: 'Planned AE #1', role: 'AE', start: '2027-04-01', end: null,
    ramp_months: 0, quarterly_quota_usd: 120000, confirmed_on: null,
  });
});

test('capacityFromText handles missing or empty text safely', () => {
  assert.deepEqual(capacityFromText(null), { currency: 'USD', reps: [] });
  assert.deepEqual(capacityFromText(''), { currency: 'USD', reps: [] });
});

// ── salesCapacity calculations ──

test('salesCapacity returns no_capacity with an ask when roster is empty', () => {
  const res = salesCapacity({ period: '2027-Q1', capacity: { currency: 'USD', reps: [] }, target: { target_usd: 400000 }, now: NOW });
  assert.equal(res.status, 'no_capacity');
  assert.equal(res.sales_capacity_usd, null);
  assert.equal(res.target_usd, 400000);
  assert.match(res.ask, /brain\/CAPACITY\.md/);
});

test('salesCapacity returns invalid_period for bad period id', () => {
  const res = salesCapacity({ period: 'bad', capacity: { currency: 'USD', reps: [] }, now: NOW });
  assert.equal(res.status, 'invalid_period');
});

test('salesCapacity computes exact linear ramp, headcount split, coverage and gap', () => {
  const capacity = {
    currency: 'USD',
    reps: [
      // Fully ramped before 2027-Q1
      { name: 'Dana Whitlow', role: 'AE', start: '2026-06-01', end: null, ramp_months: 3, quarterly_quota_usd: 150000, confirmed_on: '2026-12-10' },
      // Starts day 1 of 2027-Q1 with a 3-month linear ramp -> exact 50% ramped across Q1
      { name: 'Samira Patel', role: 'AE', start: '2027-01-01', end: null, ramp_months: 3, quarterly_quota_usd: 150000, confirmed_on: '2026-12-10' },
      // Planned hire starting in Q2 -> not_started in Q1
      { name: 'Planned AE #1', role: 'AE', start: '2027-04-01', end: null, ramp_months: 3, quarterly_quota_usd: 150000, confirmed_on: '2026-12-10' },
      // Departed before Q1 -> departed
      { name: 'Former Rep', role: 'AE', start: '2025-01-01', end: '2026-11-30', ramp_months: 3, quarterly_quota_usd: 150000, confirmed_on: '2026-12-10' },
    ],
  };

  const res = salesCapacity({
    period: '2027-Q1',
    capacity,
    target: { target_usd: 300000, confirmed_on: '2026-12-10' },
    now: NOW,
  });

  assert.equal(res.status, 'ok');
  assert.deepEqual(res.headcount, { total: 4, active: 2, ramped: 1, ramping: 1, not_started: 1, departed: 1 });
  assert.equal(res.active_fte, 2);
  assert.equal(res.ramped_fte, 1.5);
  assert.equal(res.full_quota_usd, 300000);
  assert.equal(res.sales_capacity_usd, 225000);
  assert.equal(res.ramp_cost_usd, 75000);
  assert.equal(res.target_usd, 300000);
  assert.equal(res.capacity_coverage_pct, 75);
  assert.equal(res.capacity_gap_usd, 75000);
  assert.equal(res.capacity_surplus_usd, 0);
  assert.deepEqual(res.caveats, []);

  const dana = res.reps.find(r => r.name === 'Dana Whitlow');
  const samira = res.reps.find(r => r.name === 'Samira Patel');
  assert.equal(dana.status, 'ramped');
  assert.equal(dana.ramped_fte, 1);
  assert.equal(dana.ramp_pct, 100);
  assert.equal(dana.ramped_quota_usd, 150000);
  assert.equal(samira.status, 'ramping');
  assert.equal(samira.ramped_fte, 0.5);
  assert.equal(samira.ramp_pct, 50);
  assert.equal(samira.ramped_quota_usd, 75000);
});

test('salesCapacity prorates monthly periods to one third of quarterly quota', () => {
  const capacity = {
    currency: 'USD',
    reps: [
      { name: 'Dana Whitlow', role: 'AE', start: '2026-01-01', end: null, ramp_months: 3, quarterly_quota_usd: 150000, confirmed_on: '2026-12-10' },
    ],
  };
  const res = salesCapacity({ period: '2027-02', capacity, target: { target_usd: 40000, confirmed_on: '2026-12-10' }, now: NOW });
  assert.equal(res.status, 'ok');
  assert.equal(res.sales_capacity_usd, 50000);
  assert.equal(res.capacity_coverage_pct, 125);
  assert.equal(res.capacity_gap_usd, 0);
  assert.equal(res.capacity_surplus_usd, 10000);
});

test('salesCapacity flags missing target, stale confirmations, missing start date and missing ramp', () => {
  const capacity = {
    currency: 'USD',
    reps: [
      { name: 'No Start Rep', role: 'AE', start: null, end: null, ramp_months: null, quarterly_quota_usd: 120000, confirmed_on: '2026-01-01' },
      { name: 'New Rep', role: 'AE', start: '2026-11-01', end: null, ramp_months: null, quarterly_quota_usd: 120000, confirmed_on: '2026-12-10' },
    ],
  };
  const res = salesCapacity({ period: '2027-Q1', capacity, target: null, now: NOW });
  assert.equal(res.status, 'ok');
  assert.equal(res.target_usd, null);
  assert.equal(res.capacity_coverage_pct, null);
  assert.equal(res.capacity_gap_usd, null);
  assert.ok(res.caveats.some(c => c.includes('No target is set')));
  assert.ok(res.caveats.some(c => c.includes('2026-01-01')));
  assert.ok(res.caveats.some(c => c.includes('No Start Rep') && c.includes('no start date')));
  assert.ok(res.caveats.some(c => c.includes('New Rep') && c.includes('no ramp length')));
});

test('registry, TOP_FILES and core index expose capacity symbols', () => {
  assert.ok(METRICS.ramped_reps);
  assert.ok(METRICS.sales_capacity);
  assert.ok(METRICS.capacity_coverage);
  assert.ok(METRICS.capacity_gap);
  assert.ok(TOP_FILES.some(f => f.path === CAPACITY_BRAIN_PATH));
  assert.equal(core.CAPACITY_BRAIN_PATH, 'brain/CAPACITY.md');
  assert.equal(typeof core.salesCapacity, 'function');
  assert.equal(typeof core.loadCapacity, 'function');
});

test('GET-1937: USD roster against EUR target withholds cross-currency coverage and gap with a caveat', () => {
  const eurTargets = core.targetsFromText('---\ncurrency: EUR\n---\n| Period | New business target | Confirmed |\n| --- | --- | --- |\n| 2027-Q1 | €150,000 | 2026-12-15 |\n');
  const target = core.targetFor(eurTargets, '2027-Q1');
  assert.equal(target.currency, 'EUR');
  const capacity = {
    currency: 'USD',
    reps: [{ name: 'Dana', role: 'AE', start: '2025-01-01', end: null, ramp_months: 3, quarterly_quota_usd: 150_000, confirmed_on: '2026-12-15' }],
  };
  const res = salesCapacity({ period: '2027-Q1', capacity, target, now: NOW });
  assert.equal(res.status, 'ok');
  assert.equal(res.capacity_coverage_pct, null);
  assert.equal(res.capacity_gap_usd, null);
  assert.equal(res.capacity_surplus_usd, null);
  assert.ok(res.caveats.some(c => /USD/.test(c) && /EUR/.test(c)));
});

test('unreadable start date or ramp excludes the row from totals and emits a clear caveat instead of counting as ramped', () => {
  const md = [
    '---',
    'title: Capacity',
    'currency: USD',
    '---',
    '| Rep | Role | Start | End | Ramp (months) | Quarterly quota | Confirmed |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| Dana Whitlow | AE | 2025-01-01 | - | 3 | $150,000 | 2026-12-15 |',
    '| Planned AE #1 | AE | Q2 2027 | - | ramp 3 | $150,000 | 2026-12-15 |',
    '| Sam Rivera | AE | 2027-01-01 | - | three | $100,000 | 2026-12-15 |',
  ].join('\n');
  const parsed = capacityFromText(md);
  assert.equal(parsed.reps.length, 3);
  assert.deepEqual(parsed.reps[1].invalid_fields, ['Start "Q2 2027"', 'Ramp "ramp 3"']);
  assert.deepEqual(parsed.reps[2].invalid_fields, ['Ramp "three"']);

  const res = salesCapacity({ period: '2027-Q1', capacity: parsed, target: null, now: NOW });
  assert.equal(res.status, 'ok');
  assert.equal(res.sales_capacity_usd, 150_000, 'only Dana counts; unreadable planned hire and ramp row are excluded');
  assert.equal(res.ramped_fte, 1);
  assert.equal(res.headcount.invalid, 2);
  assert.equal(res.reps[1].status, 'invalid');
  assert.equal(res.reps[2].status, 'invalid');
  assert.ok(res.caveats.some(c => c.includes('Planned AE #1') && c.includes('Start "Q2 2027"') && c.includes('Ramp "ramp 3"')));
  assert.ok(res.caveats.some(c => c.includes('Sam Rivera') && c.includes('Ramp "three"')));
  assert.ok(!res.caveats.some(c => c.includes('has no start date')));
  assert.ok(!res.caveats.some(c => c.includes('no ramp length set')));
});

test('archived TARGETS.md, CAPACITY.md, METRICS.md and hasBrainFile ignore status: archived front matter', async () => {
  const archivedCap = '---\ntitle: Capacity\nstatus: archived\ncurrency: USD\n---\n| Dana | AE | 2025-01-01 | - | 3 | $150,000 | 2026-12-15 |\n';
  assert.deepEqual(capacityFromText(archivedCap).reps, []);

  const archivedTargets = '---\ntitle: Targets\nstatus: archived\ncurrency: USD\n---\n| 2027-Q1 | $400,000 | 2026-12-15 |\n';
  assert.deepEqual(core.targetsFromText(archivedTargets).periods, []);

  const archivedMetrics = '---\ntitle: Metrics\nstatus: archived\nquiet_after_days: 99\n---\n';
  assert.equal(core.metricSettingsFromText(archivedMetrics).quiet_after_days, core.metricSettings(null).quiet_after_days);

  const fakeDb = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            limit: () => ({
              maybeSingle: async () => ({ data: { id: 'f1', body: archivedCap }, error: null }),
            }),
          }),
        }),
      }),
    }),
  };
  assert.equal(await core.hasBrainFile(fakeDb, 'ws-1', CAPACITY_BRAIN_PATH), false);
});
