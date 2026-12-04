// GET-1664: the forecast roll-up is served again, with what moved since the last weekly snapshot.
// Pure: no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecastReading } from '../src/lib/forecastReading.mjs';
import { readReport, REPORT_KINDS } from '../src/routes/v2/report.mjs';

const deal = (entityId, name, contribution, stage = 'evaluating', extra = {}) => ({
  entityId, name, amount: contribution * 2, stage, pWinBase: 0.4, pWin: 0.5, pCloseBase: 0.9, pClose: 1, intentMultiplier: 1, contribution, ...extra,
});

const run = (deals, over = {}) => ({
  period: { start: '2026-12-01T00:00:00.000Z', end: '2026-12-31T23:59:59.000Z', label: 'month', days_remaining: 30, calendar: 'calendar' },
  expected: deals.reduce((a, d) => a + d.contribution, 0), currency: 'USD', dealCount: deals.length, missingAmountCount: 1,
  openPipeline: 500000, deals, basis: 'blended', conversionRates: [],
  bands: { p10: 40000, p50: 60000, p90: 90000, mean: 61000, iterations: 2000, concentration: 0.3 },
  intent_coverage: { with_band: 2, accounts: 5 }, timing_sample: {}, win_model: { basis: 'prior' }, model_version: '3.0.0',
  ...over,
});

const snap = (deals, over = {}) => ({
  id: 's1', taken_at: '2026-11-24T06:00:00Z', period_start: '2026-12-01', expected: deals.reduce((a, d) => a + d.contribution, 0),
  p10: 30000, p50: 50000, p90: 80000, deal_count: deals.length, model_version: '3.0.0', basis: 'blended',
  deals: deals.map(d => ({ entityId: d.entityId, name: d.name, stage: d.stage, contribution: d.contribution })), ...over,
});

test('the reading carries the number, its band, what it rests on, and the deals that carry it', () => {
  const r = forecastReading(run([deal('a', 'Harborline', 30000), deal('b', 'Fernpoint', 20000)]), null);
  assert.equal(r.expected, 50000);
  assert.deepEqual(r.band, { p10: 40000, p50: 60000, p90: 90000, concentration: 0.3 });
  assert.equal(r.basis, 'blended');
  assert.equal(r.missing_amount_count, 1, 'deals with no amount are named, never counted as zero');
  assert.equal(r.deals.length, 2);
  assert.equal(r.since_last_snapshot, null, 'no snapshot yet: no diff, and no invented one');
});

test("an account row carries its open CRM deal's forecast category and next step, or lists several (GET-1749)", () => {
  const crm = new Map([
    ['a', [{ id: 'd1', name: 'Harborline expansion', amount: 30000, forecast_category: 'COMMIT', next_step: 'Order form to legal', next_step_at: '2026-11-30T00:00:00.000Z' }]],
    ['c', [{ id: 'd2', name: 'Lumen platform', amount: 9000, forecast_category: 'BEST_CASE', next_step: null, next_step_at: null },
           { id: 'd3', name: 'Lumen pilot', amount: 4000, forecast_category: 'PIPELINE', next_step: null, next_step_at: null }]],
  ]);
  const r = forecastReading(run([deal('a', 'Harborline', 30000), deal('b', 'Fernpoint', 20000), deal('c', 'Lumen', 13000)]), null, { crmDeals: crm });
  const a = r.deals.find(d => d.entity_id === 'a');
  assert.equal(a.crm_deal_id, 'd1');
  assert.equal(a.forecast_category, 'COMMIT');
  assert.equal(a.next_step, 'Order form to legal');
  assert.equal(a.next_step_at, '2026-11-30T00:00:00.000Z');
  assert.equal(a.crm_deals, undefined);
  const b = r.deals.find(d => d.entity_id === 'b');
  assert.equal(b.forecast_category, null, 'none recorded: null, never guessed');
  const c = r.deals.find(d => d.entity_id === 'c');
  assert.equal(c.forecast_category, null, 'several deals: no one category stands for them');
  assert.deepEqual(c.crm_deals.map(x => x.forecast_category), ['BEST_CASE', 'PIPELINE']);
});

test('deals are capped to the ones that carry the number, with the total kept', () => {
  const many = Array.from({ length: 40 }, (_, i) => deal(`d${i}`, `Deal ${i}`, 1000 - i));
  const r = forecastReading(run(many), null, { dealCap: 25 });
  assert.equal(r.deals.length, 25);
  assert.equal(r.deals_total, 40);
});

test('since the last snapshot: the change, and which deals came in, dropped out or moved', () => {
  const before = [deal('a', 'Harborline', 30000, 'evaluating'), deal('b', 'Fernpoint', 20000), deal('c', 'Lumen Labs', 5000)];
  const now = [deal('a', 'Harborline', 45000, 'negotiating'), deal('b', 'Fernpoint', 19800), deal('d', 'Cobalt Row', 8000)];
  const r = forecastReading(run(now), snap(before));
  const s = r.since_last_snapshot;
  assert.equal(s.taken_at, '2026-11-24T06:00:00Z');
  assert.equal(s.change.expected, 72800 - 55000);
  assert.equal(s.change.p50, 10000);
  assert.deepEqual(s.added.map(d => d.name), ['Cobalt Row']);
  assert.deepEqual(s.dropped.map(d => d.name), ['Lumen Labs']);
  assert.equal(s.moved[0].name, 'Harborline');
  assert.equal(s.moved[0].delta, 15000);
  assert.equal(s.moved[0].stage_from, 'evaluating');
  assert.equal(s.moved[0].stage_to, 'negotiating');
  assert.ok(!s.moved.some(d => d.name === 'Fernpoint'), 'a 1% wobble is not a move');
});

test('a snapshot from another model version is compared, but flagged', () => {
  const r = forecastReading(run([deal('a', 'Harborline', 30000)]), snap([deal('a', 'Harborline', 30000)], { model_version: '2.0.0' }));
  assert.match(r.since_last_snapshot.caveat, /model changed/);
});

test('reports serves forecast: month by default, quarter when asked, with the snapshot it diffed', async () => {
  assert.ok(REPORT_KINDS.includes('forecast'));
  const calls = [];
  const builders = {
    forecast: async (supabase, ws, opts) => { calls.push(opts); return forecastReading(run([deal('a', 'Harborline', 30000)]), null); },
  };
  const r = await readReport('forecast', { period: 'quarter' }, { supabase: {}, workspaceId: 'ws', builders, now: 0 });
  assert.equal(r.status, 200);
  assert.equal(r.body.kind, 'forecast');
  assert.deepEqual(r.body.params, { period: 'quarter' });
  assert.equal(calls[0].period.period, 'quarter');
  const d = await readReport('forecast', { period: 'decade' }, { supabase: {}, workspaceId: 'ws', builders, now: 0 });
  assert.deepEqual(d.body.params, { period: 'month' });
});

test('with no CRM the reading says its rows are accounts, not CRM deals, and what it left out (GET-1751)', () => {
  const none = forecastReading(run([], { crm_deals: false, left_out: { people: 4, sending_hosts: 1 } }), null);
  assert.match(none.rows_are, /accounts, not CRM deals/);
  assert.deepEqual([none.left_out.people, none.left_out.sending_hosts], [4, 1]);
  const crm = forecastReading(run([], { crm_deals: true, left_out: { people: 0, sending_hosts: 0 } }), null);
  assert.match(crm.rows_are, /deals from the CRM/);
  assert.equal(crm.left_out, undefined, 'nothing left out, nothing said');
});
