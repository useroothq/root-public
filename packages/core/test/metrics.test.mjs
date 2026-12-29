// The semantic layer (GET-1660): one definition for every number. Win rate is the first measure
// in the registry, because it was counted four ways: with and without no-decision deals in the
// denominator, rounded to a whole percent, a tenth, or left as a fraction.
//
// Run: (cd packages/core && npx tsc) && node --test packages/core/test/metrics.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { METRICS, METRIC_SETTINGS_DEFAULTS, METRICS_BRAIN_PATH, metricSettings, metricSettingsFromText, loadMetricSettings, metricsBrainTemplate,
  winRate, describeMetric, definitionsFor, metricCatalog, avgDealSize, pipelineValue, daysToClose } from '../dist/metrics/index.mjs';
import { METRICS_PATH, TOP_FILES, parseFile } from '../dist/brain/markdown.mjs';
import { ENGAGEMENT_DEFS } from '../dist/services/engagement.mjs';
import { reportStats } from '../dist/services/winLoss.mjs';

test('win rate: won over every decided deal, no-decision counted against by default', () => {
  const r = winRate({ won: 3, lost: 3, no_decision: 4 });
  assert.equal(r.value_pct, 30);
  assert.equal(r.won, 3);
  assert.equal(r.denominator, 10);
  assert.match(r.definition, /no decision/i);
});

test('win rate: a workspace can leave no-decision deals out', () => {
  const r = winRate({ won: 3, lost: 3, no_decision: 4 }, { no_decision_counts_as_loss: false });
  assert.equal(r.value_pct, 50);
  assert.equal(r.denominator, 6);
  assert.match(r.definition, /left out/i);
});

test('win rate: one decimal, and null with nothing closed rather than 0', () => {
  assert.equal(winRate({ won: 1, lost: 2 }).value_pct, 33.3);
  assert.equal(winRate({ won: 0, lost: 0, no_decision: 0 }).value_pct, null);
  assert.equal(winRate({}).value_pct, null);
});

test('settings: unknown keys are dropped, missing ones take the default', () => {
  const s = metricSettings({ no_decision_counts_as_loss: false, nonsense: 1 });
  assert.equal(s.no_decision_counts_as_loss, false);
  assert.equal('nonsense' in s, false);
  assert.deepEqual(metricSettings(null), METRIC_SETTINGS_DEFAULTS);
});

test('every registered measure has a label, a unit and a definition', () => {
  for (const [key, m] of Object.entries(METRICS)) {
    assert.ok(m.label, `${key} label`);
    assert.ok(m.unit, `${key} unit`);
    assert.ok(describeMetric(key).length > 20, `${key} definition`);
  }
  assert.equal(describeMetric('nope'), null);
});

test('the win/loss report counts win rate through the registry', () => {
  const stats = reportStats([], { closed: { won: 3, lost: 3, no_decision: 4 }, closedBefore: { won: 1, lost: 2 } });
  assert.equal(stats.win_rate, winRate({ won: 3, lost: 3, no_decision: 4 }).value_pct);
  assert.equal(stats.win_rate_before, 33.3);
});

// ── Step 2: every definition in one place, the plain measures computed here ──

test('the catalog lists every measure and field with where it is served', () => {
  const cat = metricCatalog();
  const keys = cat.map(c => c.key);
  for (const k of ['win_rate', 'touches', 'deals_closed', 'pipeline_by_stage', 'health', 'days_quiet', 'engagement_trend'])
    assert.ok(keys.includes(k), k);
  for (const c of cat) assert.ok(c.computed_by || c.served_by, `${c.key} says where its number comes from`);
});

test('the engagement definitions are the registry\'s', () => {
  assert.deepEqual(ENGAGEMENT_DEFS, definitionsFor(['engagement_trend', 'multi_threading', 'response_time_days']));
  assert.doesNotMatch(describeMetric('stage') ?? '', /undefined/);
});

test('average won deal size skips deals with no amount and says how many it used', () => {
  const r = avgDealSize([{ outcome: 'won', value_usd: 1000 }, { outcome: 'won', value_usd: 3000 }, { outcome: 'won' }, { outcome: 'lost', value_usd: 9000 }]);
  assert.equal(r.value_usd, 2000);
  assert.equal(r.deals_with_value, 2);
  assert.equal(avgDealSize([{ outcome: 'lost', value_usd: 5 }]).value_usd, null);
});

test('open pipeline value sums the open deals only', () => {
  const r = pipelineValue([{ value_usd: 100 }, { outcome: 'open', amount: 50 }, { outcome: 'won', value_usd: 999 }, { outcome: 'no_decision', value_usd: 7 }, {}]);
  assert.equal(r.value_usd, 150);
  assert.equal(r.deals, 3);
  assert.equal(r.deals_with_value, 2);
});

test('days to close is the median over deals with both dates', () => {
  const d = (open, close) => ({ opened_at: open, closed_at: close });
  const r = daysToClose([d('2026-01-01', '2026-01-11'), d('2026-01-01', '2026-01-31'), d('2026-01-01', '2026-02-20'), d(null, '2026-01-02'), d('2026-03-01', '2026-02-01')]);
  assert.equal(r.value_days, 30);
  assert.equal(r.deals, 3);
  assert.equal(daysToClose([]).value_days, null);
});

// ── Step 3: the workspace's choices live in brain/METRICS.md ──

test('METRICS.md is a top file of the brain, at the path the registry reads', () => {
  assert.equal(METRICS_PATH, METRICS_BRAIN_PATH);
  assert.ok(TOP_FILES.some(f => f.path === METRICS_PATH));
});

test('settings come from the file\'s front matter; no file, no front matter or nonsense gives the defaults', () => {
  assert.equal(metricSettingsFromText('---\ntitle: Metrics\nno_decision_counts_as_loss: false\n---\n# Metrics').no_decision_counts_as_loss, false);
  assert.deepEqual(metricSettingsFromText('# Metrics, no front matter'), METRIC_SETTINGS_DEFAULTS);
  assert.deepEqual(metricSettingsFromText(null), METRIC_SETTINGS_DEFAULTS);
  assert.equal(metricSettingsFromText('---\nno_decision_counts_as_loss: maybe\n---\n').no_decision_counts_as_loss, true);
});

test('the starting file holds the defaults, and the brain reads its front matter the same way', () => {
  const t = metricsBrainTemplate();
  assert.deepEqual(metricSettingsFromText(t), METRIC_SETTINGS_DEFAULTS);
  assert.equal(parseFile(t).meta.no_decision_counts_as_loss, METRIC_SETTINGS_DEFAULTS.no_decision_counts_as_loss);
});

const fakeDb = (body, { fail = false } = {}) => ({
  from: (table) => {
    assert.equal(table, 'workspace_context_files');
    const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: async () => { if (fail) throw new Error('boom'); return { data: body == null ? null : { body } }; } };
    return q;
  },
});

test('loadMetricSettings reads the workspace\'s file and never fails a report', async () => {
  assert.equal((await loadMetricSettings(fakeDb('---\nno_decision_counts_as_loss: false\n---\n'), 'w1')).no_decision_counts_as_loss, false);
  assert.deepEqual(await loadMetricSettings(fakeDb(null), 'w1'), METRIC_SETTINGS_DEFAULTS);
  assert.deepEqual(await loadMetricSettings(fakeDb('', { fail: true }), 'w1'), METRIC_SETTINGS_DEFAULTS);
});

// ── Step 4: a second, named win rate for comparisons, and created-to-won ──

test('the decided-deals win rate ignores no-decision whatever the setting, and is a separate definition', async () => {
  const { winRateDecided, createdToWon } = await import('../dist/metrics/index.mjs');
  const r = winRateDecided({ won: 3, lost: 3, no_decision: 4 });
  assert.equal(r.value_pct, 50);
  assert.equal(r.share, 0.5);
  assert.notEqual(r.definition, describeMetric('win_rate'));
  assert.equal(winRateDecided({}).share, null);
  assert.equal(createdToWon({ won_usd: 25_000, created_usd: 100_000 }).value_pct, 25);
  assert.equal(createdToWon({ won_usd: 5 }).value_pct, null);
});

test('the app\'s copy of the rate maths is the same file the api reads', async () => {
  const rates = await import('../dist/metrics/rates.mjs');
  const index = await import('../dist/metrics/index.mjs');
  assert.equal(rates.winRate, index.winRate);
  assert.equal(rates.winRateDecided, index.winRateDecided);
});

test('loaded through core, the stage field names the real pipeline ladder', async () => {
  const core = await import('../dist/index.js');
  assert.match(core.describeMetric('stage'), /identified > /);
});

// GET-1750: the forecast call's headline, "1.5M fully evidenced, 63% of commit; 0.9M worth questioning".
// The agent places each deal; the money is added up here.
test('commit split: two totals and the evidenced share, summed in code, with deals that carry no amount said apart', async () => {
  const { commitSplit } = await import('../dist/metrics/index.mjs');
  const s = commitSplit({
    evidenced: [{ id: 'h1', amount: 1000000 }, { id: 'h2', amount: 500000 }],
    worth_questioning: [{ id: 'f1', amount: 900000 }, { id: 'f2', amount: null }],
  });
  assert.equal(s.evidenced.total, 1500000);
  assert.equal(s.evidenced.deals, 2);
  assert.equal(s.worth_questioning.total, 900000);
  assert.equal(s.worth_questioning.deals, 2);
  assert.equal(s.worth_questioning.deals_with_amount, 1);
  assert.equal(s.commit_total, 2400000);
  assert.equal(s.evidenced_share_pct, 62.5);
  assert.ok(s.definition.length > 20);
  for (const k of ['commit_evidenced', 'commit_worth_questioning', 'commit_evidenced_share']) assert.equal(METRICS[k].compute, 'commitSplit', k);

  const empty = commitSplit({ evidenced: [], worth_questioning: [{ id: 'x', amount: null }] });
  assert.equal(empty.evidenced.total, null, 'nothing to add is null, never 0');
  assert.equal(empty.evidenced_share_pct, null);
});

test('close date moves: one count for the audit and crm_coverage, a window that still sees the value before it (GET-1782)', async () => {
  const { closeDateMoves, CLOSE_DATE_SLIPPED_MIN_MOVES } = await import('../dist/metrics/index.mjs');
  const row = (close_date, changed_at) => ({ close_date, changed_at });
  // A sync writing the same date again is not a move, whatever its format.
  const resynced = [row('2026-12-10', '2026-10-01T00:00:00Z'), row('2026-12-10T00:00:00Z', '2026-11-01T00:00:00Z'), row(String(Date.parse('2026-12-10T00:00:00Z')), '2026-11-20T00:00:00Z')];
  assert.equal(closeDateMoves(resynced).moves, 0);
  // Two real moves, out of order, the first one from a value set before the window.
  const slipped = [row('2027-02-28', '2026-11-25T00:00:00Z'), row('2026-12-10', '2026-09-01T00:00:00Z'), row('2027-01-15', '2026-11-10T00:00:00Z')];
  const m = closeDateMoves(slipped, { since: '2026-11-01T00:00:00Z' });
  assert.equal(m.moves, 2, 'the move from the pre-window value counts');
  assert.equal(m.first, '2026-12-10');
  assert.equal(m.last, '2027-02-28');
  assert.equal(closeDateMoves(slipped, { since: Date.parse('2026-11-20T00:00:00Z') }).moves, 1, 'a move before the window does not count');
  assert.equal(CLOSE_DATE_SLIPPED_MIN_MOVES, 2);
  assert.match(m.definition, /same date again is not one/);
});

test('close date edits made on one day count as one move (the day\'s last value)', async () => {
  const { closeDateMoves } = await import('../dist/metrics/index.mjs');
  const rows = [
    { close_date: '2026-12-31', changed_at: '2026-11-01T09:00:00Z' },
    { close_date: '2027-01-15', changed_at: '2026-12-03T10:00:00Z' },
    { close_date: '2027-01-31', changed_at: '2026-12-03T10:00:01Z' },
    { close_date: '2027-02-15', changed_at: '2026-12-03T10:00:02Z' },
  ];
  assert.equal(closeDateMoves(rows).moves, 1);
  assert.equal(closeDateMoves(rows).last, '2027-02-15');
  // an edit undone the same day is no move at all
  assert.equal(closeDateMoves([rows[0], { close_date: '2027-01-15', changed_at: '2026-12-03T10:00:00Z' }, { close_date: '2026-12-31', changed_at: '2026-12-03T11:00:00Z' }]).moves, 0);
});
