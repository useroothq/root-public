// GET-342 and GET-343 in the forecast: what the buyer said about timing against the CRM close date, and a close
// date that keeps moving while the stage does not. Both used to be invisible to the forecast, which counted
// every deal whose CRM close date sat inside the period at full weight.
//
// Run: node --test apps/api/tests/forecastTiming.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecastFromSnapshot } from '../src/lib/agentCrm.mjs';
import { timingIsLater, pickBuyerTiming, slipWithoutProgress } from '../src/lib/dealTiming.mjs';

const NOW = Date.parse('2026-12-07T12:00:00Z');
const QUARTER = { period: 'quarter' }; // ends 2026-12-31

const deal = (id, over = {}) => ({
  id, name: `Harborline ${id}`, amount: 10000, currency: 'USD', stage: 'negotiation', stage_label: 'Contract Sent',
  close_date: '2026-12-19T00:00:00Z', opened_at: '2026-06-01T00:00:00Z', stage_probability: 0.8, ...over,
});

test('timingIsLater: later only when the buyer starts after the day after the close date', () => {
  assert.equal(timingIsLater('2026-12-19T00:00:00Z', '2027-04-01'), true);
  assert.equal(timingIsLater('2026-12-19T00:00:00Z', '2026-12-20'), false, 'a day of slack for time zones');
  assert.equal(timingIsLater('2026-12-19T00:00:00Z', '2026-12-21'), true);
  assert.equal(timingIsLater('2026-12-19', '2026-11-01'), false, 'earlier is upside, never flagged');
  assert.equal(timingIsLater(null, '2027-04-01'), false);
});

test('pickBuyerTiming: filed on the deal beats read from the company; timing said before the deal opened is ignored', () => {
  const opened = new Map([['d1', '2026-06-01T00:00:00Z']]);
  const picked = pickBuyerTiming([
    { deal_id: 'd1', starts_on: '2027-01-15', said_at: '2026-11-20T00:00:00Z', filed: false },
    { deal_id: 'd1', starts_on: '2027-04-01', said_at: '2026-11-01T00:00:00Z', filed: true },
    { deal_id: 'd1', starts_on: '2027-09-01', said_at: '2026-03-01T00:00:00Z', filed: true },
    { deal_id: 'closed', starts_on: '2027-04-01', said_at: '2026-11-01T00:00:00Z', filed: true },
  ], opened);
  assert.equal(picked.get('d1').starts_on, '2027-04-01');
  assert.equal(picked.has('closed'), false);
});

test('slipWithoutProgress: two moves on one stage is the pattern; a stage entered after the first move is not', () => {
  const close = [
    { close_date: '2026-10-31', changed_at: '2026-09-01T00:00:00Z' },
    { close_date: '2026-11-30', changed_at: '2026-10-25T00:00:00Z' },
    { close_date: '2026-12-19', changed_at: '2026-11-25T00:00:00Z' },
  ];
  assert.deepEqual(slipWithoutProgress(close, [{ changed_at: '2026-08-01T00:00:00Z' }]), { moves: 2, slipping_without_progress: true });
  assert.deepEqual(slipWithoutProgress(close, [{ changed_at: '2026-11-01T00:00:00Z' }]), { moves: 2, slipping_without_progress: false });
  assert.deepEqual(slipWithoutProgress(close.slice(0, 2), []), { moves: 1, slipping_without_progress: false }, 'one move is a normal deal');
  assert.deepEqual(slipWithoutProgress([], []), { moves: null, slipping_without_progress: null }, 'no history is unknown, not steady');
});

function snapshot() {
  return {
    source: 'crm_sync', as_of: new Date(NOW).toISOString(),
    deals: [
      deal('hold'),                                                   // buyer: on hold until Q2 2027
      deal('later-in-q', { close_date: '2026-12-10T00:00:00Z' }),     // buyer: the 22nd, still inside the quarter
      deal('slips'),                                                  // close date moved 3 times on one stage
      deal('clean'),
      deal('won', { stage: 'closed_won', close_date: '2026-09-01T00:00:00Z' }),
    ],
    close_date_history: [
      { deal_id: 'slips', close_date: '2026-10-31', changed_at: '2026-09-01T00:00:00Z' },
      { deal_id: 'slips', close_date: '2026-11-15', changed_at: '2026-10-20T00:00:00Z' },
      { deal_id: 'slips', close_date: '2026-11-30', changed_at: '2026-11-10T00:00:00Z' },
      { deal_id: 'slips', close_date: '2026-12-19', changed_at: '2026-11-28T00:00:00Z' },
      { deal_id: 'clean', close_date: '2026-12-19', changed_at: '2026-09-01T00:00:00Z' },
    ],
    stage_history: [{ deal_id: 'slips', stage: 'negotiation', changed_at: '2026-08-01T00:00:00Z' }],
    buyer_timing: [
      { deal_id: 'hold', starts_on: '2027-04-01', ends_on: '2027-06-30', said_at: '2026-11-12T00:00:00Z', claim_id: 'c-hold', filed: true },
      { deal_id: 'later-in-q', starts_on: '2026-12-22', ends_on: '2026-12-22', said_at: '2026-11-20T00:00:00Z', claim_id: 'c-q', filed: true },
    ],
  };
}

test('each deal carries the evidence on its timing', () => {
  const f = forecastFromSnapshot(snapshot(), { period: QUARTER, now: NOW });
  const row = (id) => f.deals.find((d) => d.id === id);
  assert.deepEqual(row('hold').buyer_timing, { starts_on: '2027-04-01', said_at: '2026-11-12T00:00:00Z', claim_id: 'c-hold', later_than_close: true, after_period: true });
  assert.equal(row('later-in-q').buyer_timing.later_than_close, true);
  assert.equal(row('later-in-q').buyer_timing.after_period, false);
  assert.equal(row('slips').close_date_moves, 3);
  assert.equal(row('slips').slipping_without_progress, true);
  assert.equal(row('clean').close_date_moves, 0);
  assert.equal(row('clean').slipping_without_progress, false);
  assert.equal(row('clean').buyer_timing, null);
});

test('the evidence total drops only a deal whose buyer starts after the period; the CRM total is unchanged', () => {
  const f = forecastFromSnapshot(snapshot(), { period: QUARTER, now: NOW });
  // Four open deals, each 10000 x 0.8 inside the quarter.
  assert.equal(f.expected, 32000);
  assert.equal(f.evidence.expected, 24000, 'the on-hold deal leaves; the one whose buyer still lands inside the quarter stays');
  assert.deepEqual(f.evidence.timing_after_period.map((d) => d.id), ['hold']);
  assert.deepEqual(f.evidence.timing_later_than_close.map((d) => d.id).sort(), ['hold', 'later-in-q']);
  assert.deepEqual(f.evidence.slipping_without_progress.map((d) => d.id), ['slips']);
  assert.equal(f.evidence.supports.buyer_timing, true);
  assert.equal(f.evidence.supports.close_date_history, true);
  assert.match(f.evidence.definition, /starts after the period/);
});

test('without calls or close-date history the evidence is unknown, never a clean bill', () => {
  const s = snapshot();
  delete s.buyer_timing; delete s.close_date_history; delete s.stage_history;
  const f = forecastFromSnapshot(s, { period: QUARTER, now: NOW });
  assert.equal(f.evidence.supports.buyer_timing, false);
  assert.equal(f.evidence.supports.close_date_history, false);
  assert.equal(f.evidence.expected, f.expected);
  const row = f.deals.find((d) => d.id === 'slips');
  assert.equal(row.close_date_moves, null);
  assert.equal(row.slipping_without_progress, null);
  assert.equal(row.buyer_timing, null);
});
