// GET-1930: GET /v2/report/coverage — pipeline against the period's target, from the CRM deals, counted
// by the registry's pipelineCoverage. An invented company (Harborline) with planted deals. No database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { targetsFromText, ExceptSet } from '@useroothq/core';
import { coverageFromSnapshot } from '../src/lib/agentCrm.mjs';
import { loadSyncedDeals } from '../src/lib/syncedForecast.mjs';
import { readReport, REPORT_KINDS } from '../src/routes/v2/report.mjs';
import { sqlScopeFor } from '../src/routes/v2/sql.mjs';
import { requestBook } from '../src/lib/visibility.mjs';

const NOW = Date.parse('2026-12-11T12:00:00Z');
const TARGETS = targetsFromText(`---\ntitle: Targets\n---\n| Period | New business target | Confirmed |\n| --- | --- | --- |\n| 2027-Q1 | 400k | 2026-12-01 |\n| 2026-Q4 | 900k | 2026-09-01 |\n`);

let n = 0;
const deal = (stage, amount, close, extra = {}) => ({ id: `d${++n}`, name: `Harborline deal ${n}`, stage, amount, close_date: close, currency: 'USD', ...extra });
// 10 won, 25 lost, 5 no decision in the last 12 months → the headline win rate is 25%.
const history = [
  ...Array.from({ length: 10 }, () => deal('closed_won', 30_000, '2026-06-15')),
  ...Array.from({ length: 25 }, () => deal('closed_lost', 30_000, '2026-05-10')),
  ...Array.from({ length: 5 }, () => deal('disqualified', 30_000, '2026-04-02')),
];
const open = [
  deal('proposal', 500_000, '2027-01-20'),
  deal('negotiation', 400_000, '2027-02-28'),
  deal('discovery', 300_000, '2027-03-31'),
  deal('discovery', null, '2027-03-01'),           // no amount: counted beside, adds nothing
  deal('proposal', 250_000, '2027-04-15'),        // after the period
  deal('proposal', 80_000, '2026-11-30'),         // past due
  deal('discovery', 60_000, null),                // no close date
  deal('proposal', 70_000, '2027-02-01', { archived: true }),
];
const SNAP = { source: 'crm_sync', deals: [...history, ...open] };

test('next quarter: $400k target, 25% win rate, $1.2M open in the period → $1.6M required, $400k gap', () => {
  const r = coverageFromSnapshot(SNAP, { period: '2027-Q1', targets: TARGETS, now: NOW });
  assert.equal(r.status, 'ok');
  assert.equal(r.period.id, '2027-Q1');
  assert.equal(r.target.target_usd, 400_000);
  assert.equal(r.won_in_period_usd, 0);
  assert.equal(r.remaining_target_usd, 400_000);
  assert.equal(r.open_pipeline_usd, 1_200_000);
  assert.equal(r.required_pipeline_usd, 1_600_000);
  assert.equal(r.pipeline_gap_usd, 400_000);
  assert.equal(r.coverage_x, 3);
  assert.equal(r.needed_coverage_x, 4);
  assert.equal(r.win_rate_used.value_pct, 25);
  assert.equal(r.deals.open_in_period, 4);
  assert.equal(r.deals.open_in_period_without_amount, 1);
  assert.equal(r.deals.no_close_date, 1);
  assert.equal(r.deals.past_due.deals, 1);
});

test('no target for the period: asks for one', () => {
  const r = coverageFromSnapshot(SNAP, { period: '2027-Q2', targets: TARGETS, now: NOW });
  assert.equal(r.status, 'no_target');
  assert.equal(r.target, null);
  assert.match(r.ask, /TARGETS\.md/);
});

test('an old target says how old it is', () => {
  const r = coverageFromSnapshot(SNAP, { period: '2026-Q4', targets: TARGETS, now: NOW });
  assert.equal(r.target.confirmed_on, '2026-09-01');
  assert.ok(r.caveats.some(c => /confirmed 101 days ago/.test(c)));
});

test('the report: coverage is a kind, the period resolves, a CRM is required', async () => {
  assert.ok(REPORT_KINDS.includes('coverage'));
  const builders = { synced_crm: async () => SNAP, targets: async () => TARGETS, metric_settings: async () => undefined };
  const ok = await readReport('coverage', { period: 'next_quarter' }, { workspaceId: 'w', builders, now: NOW });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.kind, 'coverage');
  assert.equal(ok.body.params.period, '2027-Q1');
  assert.equal(ok.body.pipeline_gap_usd, 400_000);

  const bad = await readReport('coverage', { period: 'someday' }, { workspaceId: 'w', builders, now: NOW });
  assert.equal(bad.status, 400);

  const none = await readReport('coverage', {}, { workspaceId: 'w', now: NOW,
    builders: { synced_crm: async () => null, crm_synced: async () => false, kept_crm: async () => null, targets: async () => TARGETS, metric_settings: async () => undefined } });
  assert.equal(none.status, 200);
  assert.equal(none.body.ok, false);
  assert.equal(none.body.error, 'no_crm_deals');
});

test('the workspace\'s win-rate setting reaches the number', async () => {
  const builders = { synced_crm: async () => SNAP, targets: async () => TARGETS, metric_settings: async () => ({ no_decision_counts_as_loss: false }) };
  const r = await readReport('coverage', { period: '2027-Q1' }, { workspaceId: 'w', builders, now: NOW });
  assert.equal(r.body.win_rate_used.no_decision_counts_as_loss, false);
  assert.equal(r.body.win_rate_used.value_pct, 28.6); // 10 / 35
  assert.ok(r.body.caveats.some(c => /no decision/i.test(c)));
});

// Part 2: with four past quarters of CRM history, the coverage needed is learned, not 1 ÷ win rate.
// Each quarter of 2026: four $100k Harborline deals open on day one closing inside it (one won, one lost, two
// slipped to 2028) and one $50k deal created and won inside it → 400k start ÷ 150k won = 2.7x needed.
function pastQuarter(y, q) {
  const m = (q - 1) * 3 + 1;
  const iso = (mm, d) => new Date(Date.UTC(y, mm - 1, d)).toISOString();
  const before = new Date(Date.UTC(y, m - 2, 1)).toISOString();
  const mid = iso(m + 1, 10), inQ = iso(m + 2, 20).slice(0, 10);
  const deals = [], stage_history = [], close_date_history = [];
  const add = (k, stage, amount, opened, decided, laterClose = null) => {
    const id = `h${y}q${q}${k}`;
    deals.push({ id, name: `Harborline ${id}`, stage, amount, currency: 'USD', opened_at: opened, close_date: laterClose ?? inQ });
    stage_history.push({ deal_id: id, stage: 'qualified', changed_at: opened });
    if (decided) stage_history.push({ deal_id: id, stage, changed_at: decided });
    close_date_history.push({ deal_id: id, close_date: inQ, changed_at: opened });
    if (laterClose) close_date_history.push({ deal_id: id, close_date: laterClose, changed_at: mid });
  };
  add('w', 'closed_won', 100_000, before, mid);
  add('l', 'closed_lost', 100_000, before, mid);
  add('s1', 'proposal', 100_000, before, null, '2028-06-30');
  add('s2', 'proposal', 100_000, before, null, '2028-06-30');
  add('n', 'closed_won', 50_000, iso(m, 15), mid);
  return { deals, stage_history, close_date_history };
}

test('four past quarters of history: required pipeline uses the coverage this team has needed, and says so', () => {
  const qs = [1, 2, 3, 4].map(q => pastQuarter(2026, q));
  const snap = {
    source: 'crm_sync',
    deals: [...qs.flatMap(q => q.deals), ...open.filter(d => !d.archived)],
    stage_history: qs.flatMap(q => q.stage_history),
    close_date_history: qs.flatMap(q => q.close_date_history),
  };
  const r = coverageFromSnapshot(snap, { period: '2027-Q1', targets: TARGETS, now: Date.parse('2027-01-02T12:00:00Z') });
  assert.equal(r.basis, 'history');
  assert.equal(r.learned_coverage.periods_used, 4);
  assert.equal(r.needed_coverage_x, 2.7);
  assert.equal(r.learned_coverage.conversion_pct, 25);
  assert.equal(r.learned_coverage.created_in_period_share_pct, 33.3);
  assert.equal(r.required_pipeline_usd, 1_066_667);
  assert.ok(r.caveats.some(c => /read the required pipeline as a floor/.test(c)));
  assert.equal(r.pipeline_created.past_periods.find(p => p.id === '2026-Q3').pipeline_created_usd, 450000);
  assert.match(r.pipeline_created.definition, /opened in the CRM/);
});

test('no history in the snapshot: falls back to the win rate and says how many quarters it found', () => {
  const r = coverageFromSnapshot(SNAP, { period: '2027-Q1', targets: TARGETS, now: NOW });
  assert.equal(r.basis, 'win_rate');
  assert.equal(r.learned_coverage.status, 'too_little_history');
  assert.ok(r.caveats.some(c => /fewer than the 4 needed/.test(c)));
});

test('GET-1937: coverage runs production loadSyncedDeals + run_readonly_sql with both book and hidden scopes, excluding private deals', async () => {
  const cols = ['entity_id', 'crm_id', 'name', 'amount', 'currency', 'stage', 'stage_label', 'close_date', 'opened_at', 'owner_id', 'account_entity_id', 'archived', 'stage_probability', 'forecast_category', 'next_step', 'next_step_at'];
  const toRow = (d) => [d.id, d.id, d.name, d.amount, d.currency, d.stage, d.stage, d.close_date, d.opened_at ?? '2026-01-01', null, 'co1', false, null, null, null, null];
  const visibleDeal = deal('proposal', 300_000, '2027-02-15', { id: 'deal-visible' });
  const privateDeal = deal('proposal', 900_000, '2027-02-15', { id: 'deal-private' });
  const allDeals = [...history, visibleDeal, privateDeal];
  const rpcCalls = [];
  const mockSupabase = {
    rpc: async (name, params) => {
      if (name !== 'run_readonly_sql') return { data: null, error: null };
      rpcCalls.push(params);
      if (/from deal_stage_history/i.test(params.query)) return { data: { columns: ['deal_entity_id', 'stage', 'changed_at'], rows: [] }, error: null };
      const kept = allDeals.filter((d) => {
        if (Array.isArray(params.hidden) && params.hidden.includes(d.id)) return false;
        if (Array.isArray(params.book) && !params.book.includes(d.id)) return false;
        return true;
      });
      return { data: { columns: cols, rows: kept.map(toRow) }, error: null };
    },
    from: () => {
      const q = { select: () => q, eq: () => q, is: () => q, in: () => q, neq: () => q, order: () => q, range: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }), then: (res) => Promise.resolve({ data: [], error: null }).then(res) };
      return q;
    },
  };

  // 1) Closed workspace member book scope via requestBook -> sqlScopeFor
  const req = { workspaceId: 'w', viewerScope: 'member', memberUserId: 'u1', bookWorkspaceId: 'w', book: new Set([...history.map(d => d.id), 'deal-visible']) };
  const memberScope = sqlScopeFor(req, await requestBook(mockSupabase, 'w', req));
  assert.equal(memberScope.member, 'u1');
  assert.ok(memberScope.book.includes('deal-visible') && !memberScope.book.includes('deal-private'));

  const builders = {
    synced_crm: loadSyncedDeals,
    decided_close_history: async () => [],
    targets: async () => TARGETS,
    metric_settings: async () => undefined,
  };
  const rMember = await readReport('coverage', { period: '2027-Q1' }, { supabase: mockSupabase, workspaceId: 'w', scope: memberScope, builders, now: NOW });
  assert.equal(rMember.status, 200);
  assert.equal(rMember.body.open_pipeline_usd, 300_000, 'member book excludes private $900k deal through production loadSyncedDeals');
  assert.deepEqual(rpcCalls[0].book, memberScope.book);

  // 2) Admin / open workspace with personal hidden ExceptSet -> { member: null, book: null, hidden: ['deal-private'] }
  const hiddenScope = sqlScopeFor({ viewerScope: 'admin' }, new ExceptSet(['deal-private']));
  assert.deepEqual(hiddenScope, { member: null, book: null, hidden: ['deal-private'] });
  const rHidden = await readReport('coverage', { period: '2027-Q1' }, { supabase: mockSupabase, workspaceId: 'w', scope: hiddenScope, builders, now: NOW });
  assert.equal(rHidden.status, 200);
  assert.equal(rHidden.body.open_pipeline_usd, 300_000, 'hidden scope excludes private $900k deal through production loadSyncedDeals');
  assert.ok(rpcCalls.some(c => Array.isArray(c.hidden) && c.hidden.includes('deal-private')));

  // 3) Restricted scopes must NEVER fall back to an unrestricted workspace-wide kept_crm snapshot
  let keptCalled = false;
  const fallbackBuilders = {
    synced_crm: async () => null,
    crm_synced: async () => false,
    kept_crm: async () => { keptCalled = true; return { source: 'agent_snapshot', deals: [privateDeal] }; },
    targets: async () => TARGETS,
    metric_settings: async () => undefined,
  };
  const rEmptyMember = await readReport('coverage', { period: '2027-Q1' }, { workspaceId: 'w', scope: { member: 'u1', book: [], hidden: [] }, builders: fallbackBuilders, now: NOW });
  assert.equal(rEmptyMember.body.ok, false);
  assert.equal(rEmptyMember.body.error, 'no_crm_deals');
  const rHiddenOnly = await readReport('coverage', { period: '2027-Q1' }, { workspaceId: 'w', scope: hiddenScope, builders: fallbackBuilders, now: NOW });
  assert.equal(rHiddenOnly.body.ok, false);
  assert.equal(rHiddenOnly.body.error, 'no_crm_deals');
  assert.equal(keptCalled, false, 'kept_crm is never read for restricted scopes');
});

test('GET-1937: EUR target against USD deals withholds cross-currency coverage and flags currency_mismatch', () => {
  const eurTargets = targetsFromText('---\ncurrency: EUR\n---\n| Period | New business target | Confirmed |\n| --- | --- | --- |\n| 2027-Q1 | €400,000 | 2026-12-01 |\n');
  const r = coverageFromSnapshot(SNAP, { period: '2027-Q1', targets: eurTargets, now: NOW });
  assert.equal(r.status, 'currency_mismatch');
  assert.equal(r.coverage_x, null);
  assert.equal(r.pipeline_gap_usd, null);
  assert.ok(r.caveats.some(c => /EUR/.test(c) && /USD/.test(c)));
});

test('GET-1937: mixed currencies (period or historical JPY losses + USD wins) withhold coverage, while ancient amountless churned EUR deals do not', () => {
  const usdTargets = targetsFromText('---\ncurrency: USD\n---\n| Period | New business target | Confirmed |\n| --- | --- | --- |\n| 2027-Q1 | $100,000 | 2026-12-01 |\n');
  const mixedSnap = {
    source: 'crm_sync',
    deals: [
      deal('closed_won', 100_000, '2027-01-15', { currency: 'EUR' }),
      deal('closed_lost', 50_000, '2026-08-10', { currency: 'USD' }),
    ],
  };
  const r = coverageFromSnapshot(mixedSnap, { period: '2027-Q1', targets: usdTargets, now: NOW });
  assert.equal(r.status, 'currency_mismatch');
  assert.equal(r.coverage_x, null);
  assert.equal(r.pipeline_gap_usd, null);

  // An amountless churned 2010 EUR record AND an unrelated future 2028 EUR deal must NOT break valid USD coverage
  const noiseSnap = {
    source: 'crm_sync',
    deals: [
      ...history,
      deal('proposal', 400_000, '2027-02-15', { currency: 'USD' }),
      deal('churned', null, '2010-05-01', { currency: 'EUR' }),
      deal('proposal', 500_000, '2028-06-15', { currency: 'EUR' }),
    ],
  };
  const rNoise = coverageFromSnapshot(noiseSnap, { period: '2027-Q1', targets: usdTargets, now: NOW });
  assert.equal(rNoise.status, 'ok', 'amountless ancient churned EUR and unrelated future EUR deal do not break valid USD coverage');
  assert.equal(rNoise.coverage_x, 4);

  // Mixed historical currencies (4 quarters of USD wins + JPY losses) must never corrupt learned coverage
  const qs = [1, 2, 3, 4].map(q => pastQuarter(2026, q));
  const jpyLoss = {
    id: 'jpy-loss', name: 'Tokyo Deal', stage: 'closed_lost', amount: 50_000_000, currency: 'JPY',
    opened_at: '2026-08-01T00:00:00Z', close_date: '2026-11-15',
  };
  const mixedHistSnap = {
    source: 'crm_sync',
    deals: [...qs.flatMap(q => q.deals), jpyLoss, deal('proposal', 200_000, '2027-02-15', { currency: 'USD' })],
    stage_history: [...qs.flatMap(q => q.stage_history), { deal_id: 'jpy-loss', stage: 'qualified', changed_at: '2026-08-01T00:00:00Z' }, { deal_id: 'jpy-loss', stage: 'closed_lost', changed_at: '2026-11-15T00:00:00Z' }],
    close_date_history: [...qs.flatMap(q => q.close_date_history), { deal_id: 'jpy-loss', close_date: '2026-11-15', changed_at: '2026-08-01T00:00:00Z' }],
  };
  const rHist = coverageFromSnapshot(mixedHistSnap, { period: '2027-Q1', targets: usdTargets, now: Date.parse('2027-01-02T12:00:00Z') });
  assert.equal(rHist.status, 'currency_mismatch');
  assert.equal(rHist.needed_coverage_x, null, 'JPY+USD mixed history must never produce a bogus coverage ratio');
  assert.equal(rHist.pipeline_gap_usd, null);
  assert.ok(rHist.caveats.some(c => /JPY/.test(c) && /USD/.test(c)));

  // Mixed-currency created pipeline ($100 USD closing this quarter + €200 EUR closing next quarter)
  // AND mixed-currency past_due deals must each withhold mixed sums and emit clear caveats.
  const q1Now = Date.parse('2027-02-15T12:00:00Z');
  const mixedCreatedSnap = {
    source: 'crm_sync',
    deals: [
      deal('proposal', 100, '2027-03-10', { currency: 'USD', opened_at: '2027-01-10T00:00:00Z' }),
      deal('proposal', 200, '2027-05-10', { currency: 'EUR', opened_at: '2027-01-15T00:00:00Z' }),
      deal('proposal', 50, '2026-11-10', { currency: 'USD', opened_at: '2026-10-01T00:00:00Z' }),
      deal('proposal', 75, '2026-11-12', { currency: 'EUR', opened_at: '2026-10-01T00:00:00Z' }),
    ],
  };
  const rCreated = coverageFromSnapshot(mixedCreatedSnap, { period: '2027-Q1', targets: usdTargets, now: q1Now });
  assert.equal(rCreated.pipeline_created.in_period_so_far_usd, null, 'mixed USD+EUR created pipeline withheld instead of summed to $300');
  assert.equal(rCreated.deals.past_due.amount_usd, null, 'mixed USD+EUR past-due total withheld');
  assert.ok(rCreated.caveats.some(c => /Deals created in 2027-Q1 are in multiple currencies/.test(c)));
  assert.ok(rCreated.caveats.some(c => /Past-due open deals are in multiple currencies/.test(c)));

  // Mixed current open pipeline (100 USD + 200 EUR closing in 2027-Q1) must withhold open_pipeline_usd
  // and never emit a stale "Read by_currency" caveat.
  const mixedOpenSnap = {
    source: 'crm_sync',
    deals: [
      deal('proposal', 100, '2027-02-10', { currency: 'USD' }),
      deal('proposal', 200, '2027-02-20', { currency: 'EUR' }),
    ],
  };
  const rOpen = coverageFromSnapshot(mixedOpenSnap, { period: '2027-Q1', targets: usdTargets, now: NOW });
  assert.equal(rOpen.status, 'currency_mismatch');
  assert.equal(rOpen.open_pipeline_usd, null, 'mixed USD+EUR open_pipeline_usd withheld instead of summed to 300');
  assert.ok(rOpen.caveats.some(c => /Open deals closing in 2027-Q1 are in multiple currencies/.test(c)));
  assert.ok(!rOpen.caveats.some(c => /Read by_currency/.test(c)), 'coverage caveats never reference nonexistent by_currency');
});
