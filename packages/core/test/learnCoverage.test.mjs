// Coverage learned from past periods (GET-1930, part 2): the pipeline on each past quarter's first day,
// rebuilt from the CRM history, against what was won in that quarter.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { learnCoverage, pastPeriods, pipelineCoverage, winRate, outcomeCounts, LEARN_MIN_PERIODS, METRICS } from '../dist/index.js';

const NOW = Date.parse('2027-01-15T12:00:00Z');
const iso = (y, m, d) => new Date(Date.UTC(y, m - 1, d)).toISOString();
const day = (y, m, d) => iso(y, m, d).slice(0, 10);

// One Harborline-style quarter: four $100k deals open on day one with a close date inside the quarter
// (one won, one lost, two slipped to 2028), and one $50k deal created and won inside it.
// Starting pipeline 400k, won 150k: coverage needed 2.7x, 25% of the start won, 50% slipped, 25% lost.
function quarter(y, q) {
  const m = (q - 1) * 3 + 1;
  const before = iso(y, m, 1).slice(0, 10) === day(y, 1, 1) ? iso(y - 1, 12, 1) : iso(y, m - 1, 1);
  const mid = iso(y, m + 1, 10), inQ = day(y, m + 2, 20);
  const id = (k) => `${y}q${q}-${k}`;
  const deals = [], stage_history = [], close_date_history = [];
  const add = (k, stage, amount, opened, decided, closeAtOpen, laterClose = null) => {
    deals.push({ id: id(k), stage, amount, opened_at: opened, close_date: laterClose ?? closeAtOpen });
    stage_history.push({ deal_id: id(k), stage: 'qualified', changed_at: opened });
    if (decided) stage_history.push({ deal_id: id(k), stage, changed_at: decided });
    close_date_history.push({ deal_id: id(k), close_date: closeAtOpen, changed_at: opened });
    if (laterClose) close_date_history.push({ deal_id: id(k), close_date: laterClose, changed_at: mid });
  };
  add('won', 'closed_won', 100000, before, mid, inQ);
  add('lost', 'closed_lost', 100000, before, mid, inQ);
  add('slip1', 'proposal', 100000, before, null, inQ, '2028-06-30');
  add('slip2', 'proposal', 100000, before, null, inQ, '2028-06-30');
  add('new', 'closed_won', 50000, iso(y, m, 15), mid, inQ);
  return { deals, stage_history, close_date_history };
}
const merge = (...qs) => ({
  deals: qs.flatMap(q => q.deals), stage_history: qs.flatMap(q => q.stage_history), close_date_history: qs.flatMap(q => q.close_date_history),
});

test('past periods: complete quarters before today, newest first, never more than 24 months back', () => {
  const qs = pastPeriods('quarter', NOW);
  assert.deepEqual(qs.map(p => p.id), ['2026-Q4', '2026-Q3', '2026-Q2', '2026-Q1', '2025-Q4', '2025-Q3', '2025-Q2', '2025-Q1']);
  assert.equal(new Date(qs[0].start).toISOString(), '2026-10-01T00:00:00.000Z');
  const ms = pastPeriods('month', NOW);
  assert.equal(ms[0].id, '2026-12');
  assert.equal(ms.length, 24);
  // Mid-quarter and end-of-quarter dates still return all 8 complete past quarters (not 7).
  const midQ = pastPeriods('quarter', Date.UTC(2026, 11, 17));
  assert.equal(midQ.length, 8);
  assert.equal(midQ[0].id, '2026-Q3');
  assert.equal(midQ[7].id, '2024-Q4');
});

test('four quarters of history: coverage needed is starting pipeline ÷ won, with slipped, lost and created-in-quarter wins counted', () => {
  const r = learnCoverage({ ...merge(quarter(2026, 1), quarter(2026, 2), quarter(2026, 3), quarter(2026, 4)), now: NOW });
  assert.equal(r.status, 'learned');
  assert.equal(r.periods_used, 4);
  const q4 = r.periods.find(p => p.id === '2026-Q4');
  assert.equal(q4.starting_pipeline_usd, 400000);
  assert.equal(q4.starting_deals, 4);
  assert.equal(q4.won_from_start_usd, 100000);
  assert.equal(q4.lost_usd, 100000);
  assert.equal(q4.slipped_usd, 200000);
  assert.equal(q4.won_created_in_period_usd, 50000);
  assert.equal(q4.won_total_usd, 150000);
  assert.equal(q4.conversion_pct, 25);
  assert.equal(q4.pipeline_created_usd, 50000);
  assert.equal(r.periods.find(p => p.id === '2026-Q3').pipeline_created_usd, 450000, 'the next quarter\'s four starting deals plus the deal created and won');
  assert.equal(r.needed_coverage_x, 2.7);
  assert.deepEqual(r.range_x, { low: 2.7, high: 2.7 });
  assert.equal(r.conversion_pct, 25);
  assert.equal(r.slipped_pct, 50);
  assert.equal(r.lost_pct, 25);
  assert.equal(r.created_in_period_share_pct, 33.3);
  assert.equal(r.estimated_close_dates, 0);
  assert.match(r.definition, /first day/);
});

test('the same history gives the same answer every run', () => {
  const data = merge(quarter(2026, 1), quarter(2026, 2), quarter(2026, 3), quarter(2026, 4));
  assert.deepEqual(learnCoverage({ ...data, now: NOW }), learnCoverage({ ...data, now: NOW }));
});

test('fewer usable quarters than needed: too little history, and coverage falls back to the win rate and says why', () => {
  const r = learnCoverage({ ...merge(quarter(2026, 2), quarter(2026, 3), quarter(2026, 4)), now: NOW });
  assert.equal(r.status, 'too_little_history');
  assert.equal(r.periods_used, 3);
  assert.equal(r.periods_needed, LEARN_MIN_PERIODS.quarter);
  const wr = winRate(outcomeCounts([...Array(10).fill({ outcome: 'won' }), ...Array(25).fill({ outcome: 'lost' }), ...Array(5).fill({ outcome: 'no_decision' })]));
  const cov = pipelineCoverage({ target_usd: 400000, won_usd: 0, open_in_period_usd: 1200000, win_rate: wr, learned: r });
  assert.equal(cov.basis, 'win_rate');
  assert.equal(cov.required_pipeline_usd, 1600000);
  assert.ok(cov.caveats.some(c => /3 usable past quarters/.test(c)));
});

test('with a learned number, required pipeline and the gap come from it, and the answer says so', () => {
  const learned = learnCoverage({ ...merge(quarter(2026, 1), quarter(2026, 2), quarter(2026, 3), quarter(2026, 4)), now: NOW });
  const wr = winRate(outcomeCounts([...Array(10).fill({ outcome: 'won' }), ...Array(30).fill({ outcome: 'lost' })]));
  const cov = pipelineCoverage({ target_usd: 400000, won_usd: 0, open_in_period_usd: 800000, win_rate: wr, learned });
  assert.equal(cov.status, 'ok');
  assert.equal(cov.basis, 'history');
  assert.equal(cov.needed_coverage_x, 2.7);
  assert.equal(cov.required_pipeline_usd, 1066667);
  assert.equal(cov.pipeline_gap_usd, 266667);
  assert.equal(cov.coverage_x, 2);
  assert.equal(cov.learned_coverage.periods_used, 4);
  assert.equal(cov.learned_coverage.conversion_pct, 25);
  assert.ok(cov.caveats.some(c => /today's amounts/.test(c)));
  assert.match(cov.definition, /pooled over the quarters read/);
  assert.equal(cov.win_rate_used.key, 'win_rate', 'the win rate still travels with the answer');
});

test('a deal decided before the quarter, a churned deal and a close date outside the quarter stay out of its starting pipeline', () => {
  const base = merge(quarter(2026, 1), quarter(2026, 2), quarter(2026, 3), quarter(2026, 4));
  base.deals.push(
    { id: 'early', stage: 'closed_lost', amount: 900000, opened_at: iso(2026, 8, 1), close_date: '2026-11-15' },
    { id: 'churn', stage: 'churned', amount: 900000, opened_at: iso(2026, 8, 1), close_date: '2026-11-15' },
    { id: 'later', stage: 'proposal', amount: 900000, opened_at: iso(2026, 8, 1), close_date: '2027-03-01' },
  );
  base.stage_history.push({ deal_id: 'early', stage: 'closed_lost', changed_at: iso(2026, 9, 1) });
  base.close_date_history.push(
    { deal_id: 'early', close_date: '2026-11-15', changed_at: iso(2026, 8, 1) },
    { deal_id: 'churn', close_date: '2026-11-15', changed_at: iso(2026, 8, 1) },
    { deal_id: 'later', close_date: '2027-03-01', changed_at: iso(2026, 8, 1) },
  );
  const q4 = learnCoverage({ ...base, now: NOW }).periods.find(p => p.id === '2026-Q4');
  assert.equal(q4.starting_pipeline_usd, 400000);
});

test('the close date is read as it stood on day one: a deal pulled into the quarter later is not in its starting pipeline', () => {
  const base = merge(quarter(2026, 1), quarter(2026, 2), quarter(2026, 3), quarter(2026, 4));
  base.deals.push({ id: 'pulled', stage: 'closed_won', amount: 60000, opened_at: iso(2026, 8, 1), close_date: '2026-12-01' });
  base.stage_history.push({ deal_id: 'pulled', stage: 'closed_won', changed_at: iso(2026, 12, 1) });
  base.close_date_history.push(
    { deal_id: 'pulled', close_date: '2027-05-01', changed_at: iso(2026, 8, 1) },
    { deal_id: 'pulled', close_date: '2026-12-01', changed_at: iso(2026, 11, 20) },
  );
  const q4 = learnCoverage({ ...base, now: NOW }).periods.find(p => p.id === '2026-Q4');
  assert.equal(q4.starting_pipeline_usd, 400000);
  assert.equal(q4.won_total_usd, 210000, 'but its win counts in what the quarter won');
});

test('no close-date history: today\'s close date is used, counted as a best guess and said', () => {
  const data = merge(quarter(2026, 1), quarter(2026, 2), quarter(2026, 3), quarter(2026, 4));
  data.close_date_history = [];
  const r = learnCoverage({ ...data, now: NOW });
  assert.ok(r.estimated_close_dates > 0);
  assert.ok(r.caveats.some(c => /best guess/.test(c)));
});

test('the registry names both learned numbers', () => {
  assert.equal(METRICS.historical_coverage.compute, 'learnCoverage');
  assert.equal(METRICS.in_period_conversion.compute, 'learnCoverage');
  assert.match(METRICS.required_pipeline.definition({}), /historical_coverage/);
});

test('GET-1937: zero-win quarters with starting pipeline count in pooled coverage (4x100k won + 1x400k lost = 2.0x, never 1.0x)', () => {
  const mkWinQ = (y, q) => {
    const m = (q - 1) * 3 + 1;
    const before = iso(y, m, 1).slice(0, 10) === day(y, 1, 1) ? iso(y - 1, 12, 1) : iso(y, m - 1, 1);
    const mid = iso(y, m + 1, 10), inQ = day(y, m + 2, 20);
    const id = `w-${y}q${q}`;
    return {
      deals: [{ id, stage: 'closed_won', amount: 100_000, opened_at: before, close_date: inQ }],
      stage_history: [{ deal_id: id, stage: 'qualified', changed_at: before }, { deal_id: id, stage: 'closed_won', changed_at: mid }],
      close_date_history: [{ deal_id: id, close_date: inQ, changed_at: before }],
    };
  };
  const zeroWinQ = {
    deals: [{ id: 'lost-2025q4', stage: 'closed_lost', amount: 400_000, opened_at: iso(2025, 9, 1), close_date: '2025-12-15' }],
    stage_history: [{ deal_id: 'lost-2025q4', stage: 'qualified', changed_at: iso(2025, 9, 1) }, { deal_id: 'lost-2025q4', stage: 'closed_lost', changed_at: iso(2025, 11, 10) }],
    close_date_history: [{ deal_id: 'lost-2025q4', close_date: '2025-12-15', changed_at: iso(2025, 9, 1) }],
  };
  const r = learnCoverage({ ...merge(mkWinQ(2026, 1), mkWinQ(2026, 2), mkWinQ(2026, 3), mkWinQ(2026, 4), zeroWinQ), now: NOW });
  assert.equal(r.status, 'learned');
  assert.equal(r.periods_used, 5);
  assert.equal(r.needed_coverage_x, 2);
});

test('GET-1937: four zero-win quarters distinguish no_wins from too_little_history', () => {
  const mkLossQ = (y, q) => {
    const m = (q - 1) * 3 + 1;
    const before = iso(y, m, 1).slice(0, 10) === day(y, 1, 1) ? iso(y - 1, 12, 1) : iso(y, m - 1, 1);
    const mid = iso(y, m + 1, 10), inQ = day(y, m + 2, 20);
    const id = `l-${y}q${q}`;
    return {
      deals: [{ id, stage: 'closed_lost', amount: 100_000, opened_at: before, close_date: inQ }],
      stage_history: [{ deal_id: id, stage: 'qualified', changed_at: before }, { deal_id: id, stage: 'closed_lost', changed_at: mid }],
      close_date_history: [{ deal_id: id, close_date: inQ, changed_at: before }],
    };
  };
  const learned = learnCoverage({ ...merge(mkLossQ(2026, 1), mkLossQ(2026, 2), mkLossQ(2026, 3), mkLossQ(2026, 4)), now: NOW });
  assert.equal(learned.status, 'no_wins');
  assert.equal(learned.periods_used, 4);
  const cov = pipelineCoverage({ target_usd: 400_000, open_in_period_usd: 600_000, win_rate: winRate({ won: 2, lost: 6 }), learned });
  assert.ok(cov.caveats.some(c => /none closed won/.test(c)));
  assert.ok(!cov.caveats.some(c => /fewer than the 4 needed/.test(c)));
});

test('GET-1937: mixed-currency historical periods withhold every mixed subtotal and derived ratio', () => {
  // 2026-Q4: 100 USD + 100 EUR both created and won in Q4 -> won_total_usd, pipeline_created_usd, won_created_in_period_usd all null
  // Plus a 100 USD win and 100 EUR loss open at Q4 start -> starting_pipeline_usd, conversion_pct, coverage_x all null
  const mixed = learnCoverage({
    deals: [
      { id: 'cw-usd', stage: 'closed_won', amount: 100, currency: 'USD', opened_at: iso(2026, 10, 5), close_date: '2026-11-10' },
      { id: 'cw-eur', stage: 'closed_won', amount: 100, currency: 'EUR', opened_at: iso(2026, 10, 6), close_date: '2026-11-12' },
      { id: 'st-usd', stage: 'closed_won', amount: 100, currency: 'USD', opened_at: iso(2026, 9, 1), close_date: '2026-11-15' },
      { id: 'st-eur', stage: 'closed_lost', amount: 100, currency: 'EUR', opened_at: iso(2026, 9, 2), close_date: '2026-11-16' },
    ],
    stage_history: [
      { deal_id: 'cw-usd', stage: 'closed_won', changed_at: iso(2026, 11, 10) },
      { deal_id: 'cw-eur', stage: 'closed_won', changed_at: iso(2026, 11, 12) },
      { deal_id: 'st-usd', stage: 'closed_won', changed_at: iso(2026, 11, 15) },
      { deal_id: 'st-eur', stage: 'closed_lost', changed_at: iso(2026, 11, 16) },
    ],
    close_date_history: [
      { deal_id: 'st-usd', close_date: '2026-11-15', changed_at: iso(2026, 9, 1) },
      { deal_id: 'st-eur', close_date: '2026-11-16', changed_at: iso(2026, 9, 2) },
    ],
    now: NOW,
  });
  assert.equal(mixed.status, 'mixed_currency');
  const q4 = mixed.periods.find(p => p.id === '2026-Q4');
  assert.equal(q4.starting_pipeline_usd, null);
  assert.equal(q4.won_total_usd, null);
  assert.equal(q4.won_created_in_period_usd, null);
  assert.equal(q4.pipeline_created_usd, null);
  assert.equal(q4.conversion_pct, null);
  assert.equal(q4.coverage_x, null);
});
