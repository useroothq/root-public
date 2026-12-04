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

// GET-1750: the commit split and the changes since a date the user picks.
import { classifyDealChanges, dealStatesAt } from '../src/lib/forecastChanges.mjs';

const P = { start: '2026-10-01T00:00:00.000Z', end: '2026-12-31T23:59:59.999Z' };
const st = (id, name, amount, close_date, state = 'open') => [id, { id, name, amount, close_date, state }];

test('changes since a date: new, pushed, pulled in, amount changed, won, lost; outside the period is left out', () => {
  const before = new Map([
    st('p', 'Harborline renewal', 40000, '2026-12-15'),     // pushed out of the quarter
    st('q', 'Fernpoint platform', 25000, '2027-02-10'),     // pulled into it
    st('a', 'Lumen pilot', 10000, '2026-11-30'),            // amount up
    st('w', 'Harborline expansion', 30000, '2026-12-01'),   // won
    st('l', 'Fernpoint add-on', 8000, '2026-11-20'),        // lost
    st('s', 'Lumen steady', 5000, '2026-12-20'),            // nothing changed
    st('o', 'Lumen next year', 7000, '2027-05-01'),         // outside, moved inside next year
  ]);
  const after = new Map([
    st('p', 'Harborline renewal', 40000, '2027-01-20'),
    st('q', 'Fernpoint platform', 25000, '2026-12-05'),
    st('a', 'Lumen pilot', 14000, '2026-11-30'),
    st('w', 'Harborline expansion', 30000, '2026-12-01', 'won'),
    st('l', 'Fernpoint add-on', 8000, '2026-11-20', 'lost'),
    st('s', 'Lumen steady', 5000, '2026-12-20'),
    st('o', 'Lumen next year', 7000, '2027-06-01'),
    st('n', 'Harborline services', 12000, '2026-12-28'),    // new
    st('n2', 'Lumen far away', 3000, '2027-09-01'),         // new, but outside the period
  ]);
  const c = classifyDealChanges(before, after, { period: P });
  const ids = (k) => c[k].deals.map(d => d.id);
  assert.deepEqual(ids('new'), ['n']);
  assert.deepEqual(ids('pushed'), ['p']);
  assert.deepEqual(ids('pulled_in'), ['q']);
  assert.deepEqual(ids('amount_changed'), ['a']);
  assert.deepEqual(ids('won'), ['w']);
  assert.deepEqual(ids('lost'), ['l']);
  assert.equal(c.pushed.deals[0].close_date_from, '2026-12-15');
  assert.equal(c.pushed.deals[0].close_date_to, '2027-01-20');
  assert.equal(c.amount_changed.deals[0].amount_from, 10000);
  assert.equal(c.amount_changed.deals[0].amount_to, 14000);
  assert.equal(c.pushed.count, 1);
  assert.equal(c.pushed.amount, 40000);
});

test('the CRM history folds into each deal as it stood at a date', () => {
  const obs = [
    { entity_id: 'd', property: 'name', value: 'Harborline renewal', observed_at: '2026-10-01T00:00:00Z' },
    { entity_id: 'd', property: 'value', value: 30000, observed_at: '2026-10-01T00:00:00Z' },
    { entity_id: 'd', property: 'value', value: 45000, observed_at: '2026-11-25T00:00:00Z' },
    { entity_id: 'd', property: 'close_date', value: '2026-12-10', observed_at: '2026-10-01T00:00:00Z' },
    { entity_id: 'd', property: 'stage', value: 'Contract Sent', raw: { status: 'open' }, observed_at: '2026-11-01T00:00:00Z' },
    { entity_id: 'd', property: 'stage', value: 'Closed Won', raw: { status: 'won' }, observed_at: '2026-11-28T00:00:00Z' },
    { entity_id: 'late', property: 'name', value: 'Fernpoint', observed_at: '2026-11-29T00:00:00Z' },
  ];
  const at = dealStatesAt(obs, '2026-11-20T23:59:59Z');
  assert.deepEqual(at.get('d'), { id: 'd', name: 'Harborline renewal', amount: 30000, close_date: '2026-12-10', state: 'open', currency: null });
  assert.equal(at.has('late'), false, 'a deal first seen after the date did not exist then');
  const now = dealStatesAt(obs, '2026-12-04T00:00:00Z');
  assert.equal(now.get('d').state, 'won');
  assert.equal(now.get('d').amount, 45000);
});

test('commit split on the reading: the agent names the deals, the totals come back in the forecast currency', () => {
  const r = forecastReading(run([deal('a', 'Harborline', 30000), deal('b', 'Fernpoint', 20000)]), null, {
    commit: { evidenced: ['a', 'd9'], worth_questioning: ['b', 'zz'] },
    crmDeals: new Map([['c', [{ id: 'd9', name: 'Lumen platform', amount: 15000 }]]]),
  });
  assert.equal(r.commit_split.currency, 'USD');
  assert.equal(r.commit_split.evidenced.total, 60000 + 15000, 'an account row by its amount, a CRM deal by its own');
  assert.equal(r.commit_split.worth_questioning.total, 40000);
  assert.deepEqual(r.commit_split.unknown_ids, ['zz'], 'an id Root cannot place is said, never counted');
  assert.equal(r.commit_split.evidenced_share_pct, 65.2);
});

test('the forecast route: since and the commit ids reach the builder, a bad date or a deal in both groups is a 400 (GET-1750)', async () => {
  const calls = [];
  const builders = { forecast: async (_s, _w, opts) => { calls.push(opts); return forecastReading(run([deal('a', 'Harborline', 30000)]), null, { commit: opts.commit }); } };
  const NOW = Date.parse('2026-12-04T12:00:00Z');
  const r = await readReport('forecast', { period: 'quarter', since: '2026-11-20', commit_evidenced: 'a', commit_questioned: 'b,c' }, { supabase: {}, workspaceId: 'ws', builders, now: NOW });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.params, { period: 'quarter', since: '2026-11-20', commit_evidenced: 1, commit_questioned: 2 });
  assert.equal(calls[0].since, '2026-11-20');
  assert.deepEqual(calls[0].commit, { evidenced: ['a'], worth_questioning: ['b', 'c'] });
  assert.equal(r.body.commit_split.evidenced.total, 60000);

  for (const bad of ['last week', '2027-01-01']) {
    const x = await readReport('forecast', { since: bad }, { supabase: {}, workspaceId: 'ws', builders, now: NOW });
    assert.equal(x.status, 400, bad);
    assert.equal(x.body.error, 'invalid_since');
  }
  const both = await readReport('forecast', { commit_evidenced: 'a', commit_questioned: 'a' }, { supabase: {}, workspaceId: 'ws', builders, now: NOW });
  assert.equal(both.status, 400);
  assert.equal(both.body.error, 'commit_ids_in_both_groups');
});

test('commit split: a row and one of its own deals together is refused, several currencies are never added (GET-1750 review)', () => {
  const crm = new Map([['a', [{ id: 'd1', amount: 30000, currency: 'EUR' }, { id: 'd2', amount: 5000, currency: 'USD' }]]]);
  const r = forecastReading(run([deal('a', 'Harborline', 30000)]), null, { crmDeals: crm, commit: { evidenced: ['a'], worth_questioning: ['d1'] } });
  assert.equal(r.commit_split.error, 'commit_ids_overlap');
  assert.deepEqual(r.commit_split.ids, ['d1']);
  const m = forecastReading(run([deal('a', 'Harborline', 30000)]), null, { crmDeals: crm, commit: { evidenced: ['d1'], worth_questioning: ['d2'] } });
  assert.equal(m.commit_split.currency, null);
  assert.equal(m.commit_split.by_currency.EUR.evidenced.total, 30000);
  assert.equal(m.commit_split.by_currency.USD.worth_questioning.total, 5000);
  assert.match(m.commit_split.caveat, /several currencies/);
});

test('since before the period started: no snapshot to compare the number with, and it says so', () => {
  const r = forecastReading(run([deal('a', 'Harborline', 30000)]), null, { since: '2026-11-01' });
  assert.equal(r.since_last_snapshot, null);
  assert.match(r.since_note, /No forecast snapshot of this period/);
  assert.equal(forecastReading(run([]), null).since_note, undefined, 'no since, no note');
});

test('a status written at an old version never outranks a later stage change', () => {
  const obs = [
    { entity_id: 'd', property: 'status', value: 'open', observed_at: '2026-10-01T00:00:00Z' },
    { entity_id: 'd', property: 'stage', value: 'Closed Won', raw: { status: 'won' }, observed_at: '2026-11-10T00:00:00Z' },
  ];
  assert.equal(dealStatesAt(obs, '2026-11-20T00:00:00Z').get('d').state, 'won');
});

test('a disqualified deal is no decision, never lost', () => {
  const c = classifyDealChanges(new Map([st('x', 'Lumen', 1000, '2026-12-01')]), new Map([st('x', 'Lumen', 1000, '2026-12-01', 'no_decision')]), { period: P });
  assert.equal(c.lost.count, 0);
  assert.deepEqual(c.no_decision.deals.map(d => d.id), ['x']);
});
