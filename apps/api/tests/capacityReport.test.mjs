// GET-1930: GET /v2/report/capacity and GET /v2/metrics/definitions (capacity_file).
import test from 'node:test';
import assert from 'node:assert/strict';

import { readReport, REPORT_KINDS } from '../src/routes/v2/report.mjs';
import { readDefinitions } from '../src/routes/v2/metrics.mjs';

const NOW = Date.parse('2026-12-15T12:00:00Z');

const CAPACITY = {
  currency: 'USD',
  reps: [
    { name: 'Dana Whitlow', role: 'AE', start: '2026-01-01', end: null, ramp_months: 3, quarterly_quota_usd: 150000, confirmed_on: '2026-12-10' },
    { name: 'Samira Patel', role: 'AE', start: '2027-01-01', end: null, ramp_months: 3, quarterly_quota_usd: 150000, confirmed_on: '2026-12-10' },
  ],
};

const TARGETS = {
  currency: 'USD',
  periods: [
    { period: '2027-Q1', target_usd: 300000, confirmed_on: '2026-12-10' },
  ],
};

const ctx = (builders) => ({ supabase: {}, workspaceId: 'ws', builders, now: NOW });

test('capacity is a registered report kind', () => {
  assert.ok(REPORT_KINDS.includes('capacity'));
});

test('capacity report computes ramped quota against the period target', async () => {
  const r = await readReport('capacity', { period: 'next_quarter' }, ctx({
    capacity: async () => CAPACITY,
    targets: async () => TARGETS,
  }));
  assert.equal(r.status, 200);
  assert.equal(r.body.kind, 'capacity');
  assert.equal(r.body.params.period, '2027-Q1');
  assert.equal(r.body.status, 'ok');
  assert.equal(r.body.ramped_fte, 1.5);
  assert.equal(r.body.sales_capacity_usd, 225000);
  assert.equal(r.body.target_usd, 300000);
  assert.equal(r.body.capacity_coverage_pct, 75);
  assert.equal(r.body.capacity_gap_usd, 75000);
});

test('capacity report asks for brain/CAPACITY.md when no roster is set', async () => {
  const r = await readReport('capacity', { period: 'next_quarter' }, ctx({
    capacity: async () => ({ currency: 'USD', reps: [] }),
    targets: async () => TARGETS,
  }));
  assert.equal(r.status, 200);
  assert.equal(r.body.status, 'no_capacity');
  assert.match(r.body.ask, /brain\/CAPACITY\.md/);
});

test('capacity report refuses an invalid period with 400', async () => {
  const r = await readReport('capacity', { period: 'not-a-period' }, ctx({
    capacity: async () => CAPACITY,
    targets: async () => TARGETS,
  }));
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'invalid_period');
});

test('metrics definitions exposes capacity_file and the four capacity measures', async () => {
  const db = {
    from: () => ({
      select: () => ({
        eq: () => ({
          eq: () => ({
            limit: () => ({
              maybeSingle: async () => ({ data: null }),
            }),
          }),
        }),
      }),
    }),
  };
  const defs = await readDefinitions(db, 'ws', { load: async () => ({ no_decision_counts_as_loss: true, quiet_after_days: 14 }) });
  assert.equal(defs.capacity_file.path, 'brain/CAPACITY.md');
  assert.equal(defs.capacity_file.exists, false);
  assert.match(defs.capacity_file.template, /# Capacity/);
  for (const key of ['ramped_reps', 'sales_capacity', 'capacity_coverage', 'capacity_gap']) {
    assert.ok(defs.metrics.some(m => m.key === key), `missing metric definition: ${key}`);
  }
});
