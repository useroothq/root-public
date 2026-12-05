// Win/loss and the forecast from the CRM snapshot the user's own agent sent (GET-1777): with no CRM
// synced to Root, the numbers come from what the agent read through its connector.
//
// Run: node --test apps/api/tests/agentCrm.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { winLossFromSnapshot, forecastFromSnapshot, latestRecordsSnapshot } from '../src/lib/agentCrm.mjs';
import { validateAgentSnapshot } from '../src/lib/gtmAudit/agentSnapshot.mjs';
import { roadmapGate } from '../src/lib/setupSteps.mjs';
import { readReport } from '../src/routes/v2/report.mjs';
import { forecastReading } from '../src/lib/forecastReading.mjs';

const NOW = Date.parse('2026-12-04T12:00:00Z');

function snapshot() {
  const v = validateAgentSnapshot({
    as_of: '2026-12-04T10:00:00Z',
    deals: [
      { id: 'w1', name: 'Harborline - New Business', amount: 20000, stage: 'won', is_closed: true, is_won: true, close_date: '2026-10-01', opened_at: '2026-08-01' },
      { id: 'w2', name: 'Fernpoint - New Business', amount: 10000, stage: 'won', is_closed: true, is_won: true, close_date: '2026-06-01', opened_at: '2026-04-01' },
      { id: 'l1', name: 'Lumen Labs - New Business', amount: 15000, stage: 'lost', is_closed: true, is_won: false, close_date: '2026-09-01', opened_at: '2026-07-01', lost_reason: 'Price' },
      { id: 'l2', name: 'Quayside - New Business', amount: 5000, stage: 'lost', is_closed: true, is_won: false, close_date: '2026-11-01', opened_at: '2026-09-01', lost_reason: 'Went with a competitor' },
      { id: 'l3', name: 'Old Mill - New Business', amount: 8000, stage: 'lost', is_closed: true, is_won: false, close_date: '2025-01-01', opened_at: '2024-11-01' },
      // Open: one closing this month with the CRM's own probability, one next quarter, one past due, one with no amount.
      { id: 'o1', name: 'Harborline - Expansion', amount: 30000, stage: 'contract', stage_probability: 0.9, is_closed: false, close_date: '2026-12-20', opened_at: '2026-09-01',
        forecast_category: 'COMMIT', next_step: 'Order form   to legal', next_step_at: '2026-11-30' },
      { id: 'o2', name: 'Fernpoint - Platform', amount: 40000, stage: 'demo', stage_probability: 20, is_closed: false, close_date: '2027-02-15', opened_at: '2026-10-01' },
      { id: 'o3', name: 'Quayside - Renewal', amount: 12000, stage: 'proposal', is_closed: false, close_date: '2026-11-10', opened_at: '2026-06-01' },
      { id: 'o4', name: 'Lumen Labs - Pilot', stage: 'demo', is_closed: false, close_date: '2026-12-28', opened_at: '2026-11-01' },
    ],
  }, { now: NOW });
  assert.equal(v.ok, true, JSON.stringify(v.body));
  return v.snapshot;
}

test('the CRM stage probability is kept, in 0..1, and a percentage is read as one', () => {
  const s = snapshot();
  assert.equal(s.deals.find(d => d.id === 'o1').stage_probability, 0.9);
  assert.equal(s.deals.find(d => d.id === 'o2').stage_probability, 0.2);
  assert.equal(s.deals.find(d => d.id === 'o3').stage_probability, null);
  const bad = validateAgentSnapshot({ deals: [{ id: 'x', stage: 'a', stage_probability: 140 }] }, { now: NOW });
  assert.equal(bad.ok, false);
});

test("the rep's forecast category and next step ride along on the snapshot and the forecast rows (GET-1749)", () => {
  const s = snapshot();
  const o1 = s.deals.find(d => d.id === 'o1');
  assert.equal(o1.forecast_category, 'COMMIT');
  assert.equal(o1.next_step, 'Order form to legal');
  assert.equal(o1.next_step_at, '2026-11-30T00:00:00.000Z');
  assert.equal(s.deals.find(d => d.id === 'o2').forecast_category, null);
  const f = forecastFromSnapshot(s, { period: { period: 'month' }, now: NOW });
  const row = f.deals.find(d => d.id === 'o1');
  assert.equal(row.forecast_category, 'COMMIT');
  assert.equal(row.next_step, 'Order form to legal');
  assert.equal(row.next_step_at, '2026-11-30T00:00:00.000Z');
  const bad = validateAgentSnapshot({ deals: [{ id: 'x', stage: 'a', next_step_at: 'someday' }] }, { now: NOW });
  assert.equal(bad.ok, false);
});

test('win/loss from the snapshot: the closed cohort in the window, the win rate from the registry, the CRM reasons as the rep\'s account', () => {
  const out = winLossFromSnapshot(snapshot(), { months: 12, now: NOW });
  assert.equal(out.source, 'agent_connector');
  assert.equal(out.headline.won, 2);
  assert.equal(out.headline.lost, 2, 'the deal lost in January 2025 is outside 12 months');
  assert.equal(out.headline.won_value_usd, 30000);
  assert.equal(out.headline.lost_value_usd, 20000);
  assert.equal(out.headline.win_rate_pct, 50);
  assert.equal(out.rep_stated.deals_with_reason, 2);
  assert.deepEqual(out.rep_stated.causes.map(c => c.key).sort(), ['budget', 'competitor']);
  assert.equal(out.supports.headline, true);
  assert.equal(out.supports.taxonomy, false, 'no calls or emails: no cause from evidence');
  assert.equal(out.supports.report, false, 'under 20 closed deals');
  assert.ok(out.provenance.caveats.some(c => /own agent/.test(c)));
});

test('win/loss from the snapshot with nothing closed in the window says so', () => {
  const out = winLossFromSnapshot(snapshot(), { months: 1, now: NOW });
  assert.equal(out.headline.won + out.headline.lost, 0);
  assert.equal(out.supports.headline, false);
});

test('the forecast from the snapshot: CRM probability times closing inside the period, past due listed, no amount never counted as 0', () => {
  const f = forecastFromSnapshot(snapshot(), { period: { period: 'month' }, now: NOW });
  assert.equal(f.source, 'agent_connector');
  assert.equal(f.deal_count, 4);
  assert.equal(f.open_pipeline, 82000);
  assert.equal(f.missing_amount_count, 1);
  assert.equal(f.expected, 27000, 'only o1 closes this month: 30000 x 0.9');
  assert.deepEqual(f.past_due.map(d => d.id), ['o3']);
  const o1 = f.deals.find(d => d.id === 'o1');
  assert.equal(o1.p_win, 0.9);
  assert.equal(o1.p_win_basis, 'crm_stage_probability');
  assert.equal(o1.p_close, 1);
  // o2 has no stage probability in the period? It does (0.2), but it closes in February.
  assert.equal(f.deals.find(d => d.id === 'o2').p_close, 0);
  // A deal with no probability takes the snapshot's decided win rate.
  assert.equal(f.deals.find(d => d.id === 'o4').p_win_basis, 'snapshot_win_rate');
  assert.equal(f.deals.find(d => d.id === 'o4').p_win, 0.5, '2 won of 4 decided in 12 months');
  assert.ok(f.band.p10 <= f.expected && f.expected <= f.band.p90 + 1);
  assert.match(f.rows_are, /deals from your CRM/);
  const q = forecastFromSnapshot(snapshot(), { period: { period: 'quarter' }, now: NOW });
  assert.equal(q.expected, 27000, 'February is next quarter');
});

test('the roadmap gate: an audit reading is a CRM source, and the Brain is no longer required', () => {
  assert.equal(roadmapGate({ audit_readings: 1 }).ready, true);
  assert.equal(roadmapGate({ email_connected: true }).ready, true);
  assert.equal(roadmapGate({ crm_connected: true, sync: { state: 'done' } }).ready, true);
  assert.deepEqual(roadmapGate({ audit_readings: 0 }).missing.map(m => m.id), ['crm_data']);
  assert.deepEqual(roadmapGate({}).missing.map(m => m.id), ['crm_data']);
});

function fakeSnapshots(rows) {
  const q = {
    _rows: rows, _filters: [],
    select() { return q; },
    eq(k, v) { q._filters.push([k, v]); return q; },
    order() { return q; },
    limit() { return Promise.resolve({ data: q._rows.filter(r => q._filters.every(([k, v]) => r[k] === v)).slice(0, 1), error: null }); },
  };
  return { from: () => q };
}

test('the newest records snapshot, never a count-mode one', async () => {
  const s = snapshot();
  const db = fakeSnapshots([
    { id: 'c1', workspace_id: 'ws', source: 'agent_count', taken_at: '2026-12-04T11:00:00Z', snapshot: { mode: 'counts', checks: {} } },
    { id: 'r1', workspace_id: 'ws', source: 'agent_connector', taken_at: '2026-12-04T10:00:00Z', snapshot: s },
  ]);
  const got = await latestRecordsSnapshot(db, 'ws');
  assert.equal(got.kept_snapshot_id, 'r1');
  assert.equal(got.deals.length, 9);
  assert.equal(await latestRecordsSnapshot(fakeSnapshots([]), 'ws'), null);
});

test('metrics win_loss and forecast fall back to the snapshot only when Root holds no CRM deals', async () => {
  const s = snapshot();
  const kept = async () => s;
  const emptyWinLoss = async () => ({ headline: { won: 0, lost: 0, no_decision: 0 }, supports: { headline: false } });
  const noSync = async () => false;
  const wl = await readReport('win_loss', { months: 12 }, { workspaceId: 'ws', now: NOW, builders: { win_loss: emptyWinLoss, kept_crm: kept, crm_synced: noSync } });
  assert.equal(wl.body.source, 'agent_connector');
  assert.equal(wl.body.headline.won, 2);
  // A synced CRM with nothing closed in the window stays empty: never an older snapshot over it.
  const syncedEmpty = await readReport('win_loss', { months: 1 }, { workspaceId: 'ws', now: NOW, builders: { win_loss: emptyWinLoss, kept_crm: kept, crm_synced: async () => true } });
  assert.equal(syncedEmpty.body.source, undefined);

  const synced = async () => ({ headline: { won: 9, lost: 1, no_decision: 0 }, supports: { headline: true } });
  const wl2 = await readReport('win_loss', { months: 12 }, { workspaceId: 'ws', now: NOW, builders: { win_loss: synced, kept_crm: kept } });
  assert.equal(wl2.body.headline.won, 9, 'Root\'s own deals win');

  // The real reading carries crm_deals through, so the route can see there is no CRM deal.
  const noCrm = async () => forecastReading({ crm_deals: false, deals: [], period: {}, bands: {} }, null);
  const fc = await readReport('forecast', { period: 'month' }, { workspaceId: 'ws', now: NOW, builders: { forecast: noCrm, kept_crm: kept } });
  assert.equal(fc.body.source, 'agent_connector');
  assert.equal(fc.body.expected, 27000);

  const nothing = await readReport('forecast', {}, { workspaceId: 'ws', now: NOW, builders: { forecast: noCrm, kept_crm: async () => null } });
  assert.equal(nothing.body.crm_deals, false);
});

test('a deal closing today still counts, and mixed currencies are never added up silently', () => {
  const v = validateAgentSnapshot({ deals: [
    { id: 't', amount: 1000, currency: 'EUR', stage: 'x', stage_probability: 0.5, is_closed: false, close_date: '2026-12-04T00:00:00Z' },
    { id: 'u', amount: 2000, currency: 'usd', stage: 'x', stage_probability: 0.5, is_closed: false, close_date: '2026-12-10' },
  ] }, { now: NOW });
  const f = forecastFromSnapshot(v.snapshot, { period: { period: 'month' }, now: NOW });
  assert.deepEqual(f.past_due, []);
  assert.equal(f.expected, 1500);
  assert.equal(f.currency, '$');
  assert.deepEqual(f.by_currency, { EUR: { open_pipeline: 1000, expected: 500 }, USD: { open_pipeline: 2000, expected: 1000 } });
  assert.ok(f.provenance.caveats.some(c => /several currencies/.test(c)));
});

test('a disqualified deal is no decision, never a loss', () => {
  const v = validateAgentSnapshot({ deals: [
    { id: 'a', amount: 1, stage: 'disqualified', close_date: '2026-11-01' },
    { id: 'b', amount: 1, stage: 'w', is_closed: true, is_won: true, close_date: '2026-11-01' },
  ] }, { now: NOW });
  const out = winLossFromSnapshot(v.snapshot, { months: 6, now: NOW });
  assert.equal(out.headline.lost, 0);
  assert.equal(out.headline.no_decision, 1);
});

test('no sync: the commit split and the changes since a date come from the snapshots the agent sent (GET-1750)', async () => {
  const s = snapshot();
  const older = structuredClone(s);
  older.deals.find(d => d.id === 'o1').close_date = '2026-12-10';
  older.deals.find(d => d.id === 'o1').amount = 25000;
  older.deals = older.deals.filter(d => d.id !== 'o4');
  const f = forecastFromSnapshot(s, { period: { period: 'month' }, now: NOW, commit: { evidenced: ['o1'], worth_questioning: ['o4', 'o3'] }, since: { date: '2026-11-15', snapshot: { ...older, kept_at: '2026-11-14T00:00:00Z', kept_snapshot_id: 'k0' } } });
  assert.equal(f.commit_split.evidenced.total, 30000);
  assert.equal(f.commit_split.worth_questioning.deals, 2);
  assert.equal(f.commit_split.worth_questioning.deals_with_amount, 1);
  assert.equal(f.changes_since.since, '2026-11-15');
  assert.equal(f.changes_since.compared_with.snapshot_id, 'k0');
  assert.deepEqual(f.changes_since.pushed.deals.map(d => d.id), ['o1']);
  assert.deepEqual(f.changes_since.amount_changed.deals.map(d => d.id), ['o1']);
  assert.deepEqual(f.changes_since.new.deals.map(d => d.id), ['o4']);

  const none = forecastFromSnapshot(s, { period: { period: 'month' }, now: NOW, since: { date: '2026-01-01', snapshot: null } });
  assert.equal(none.changes_since.compared_with, null);
  assert.match(none.changes_since.note, /no snapshot/i);
});

test('no sync, through the route: since reads the snapshot kept at or before the date (GET-1750)', async () => {
  const s = snapshot();
  const asked = [];
  const builders = {
    forecast: async () => forecastReading({ crm_deals: false, deals: [], period: {}, bands: {} }, null),
    kept_crm: async () => s,
    kept_crm_at: async (_s, _w, at) => { asked.push(at); return { ...structuredClone(s), kept_snapshot_id: 'k1', kept_at: '2026-11-10T00:00:00Z' }; },
  };
  const r = await readReport('forecast', { period: 'month', since: '2026-11-15', commit_evidenced: 'o1' }, { workspaceId: 'ws', now: NOW, builders });
  assert.equal(r.status, 200);
  assert.equal(asked[0], '2026-11-15T23:59:59.999Z');
  assert.equal(r.body.changes_since.compared_with.snapshot_id, 'k1');
  assert.equal(r.body.changes_since.pushed.count, 0, 'same snapshot, nothing moved');
  assert.equal(r.body.commit_split.evidenced.total, 30000);
});

test('since today never compares the current snapshot with itself (GET-1782)', async () => {
  const s = { ...snapshot(), kept_snapshot_id: 'k2', kept_at: '2026-11-20T10:00:00.000Z' };
  const asked = [];
  const builders = {
    forecast: async () => forecastReading({ crm_deals: false, deals: [], period: {}, bands: {} }, null),
    kept_crm: async () => s,
    kept_crm_at: async (_s, _w, at) => { asked.push(at); return { ...structuredClone(s), kept_snapshot_id: 'k1', kept_at: '2026-11-20T08:00:00Z' }; },
  };
  const r = await readReport('forecast', { period: 'month', since: '2026-11-20' }, { workspaceId: 'ws', now: NOW, builders });
  assert.equal(r.status, 200);
  assert.equal(asked[0], '2026-11-20T09:59:59.999Z', 'capped just before the snapshot being read');
  assert.equal(r.body.changes_since.compared_with.snapshot_id, 'k1');

  // A lookup that still hands back the same snapshot is no comparison at all.
  const same = await readReport('forecast', { period: 'month', since: '2026-11-20' }, { workspaceId: 'ws', now: NOW, builders: { ...builders, kept_crm_at: async () => structuredClone(s) } });
  assert.equal(same.body.changes_since.compared_with, null);
});

test('the forecast from a kept snapshot with no since date answers (GET-1789)', async () => {
  const s = { ...snapshot(), kept_snapshot_id: 'k2', kept_at: '2026-11-20T10:00:00.000Z' };
  const builders = {
    forecast: async () => forecastReading({ crm_deals: false, deals: [], period: {}, bands: {} }, null),
    kept_crm: async () => s,
    kept_crm_at: async () => { throw new Error('no since, no earlier snapshot read'); },
  };
  const r = await readReport('forecast', { period: 'quarter' }, { workspaceId: 'ws', now: NOW, builders });
  assert.equal(r.status, 200);
  assert.equal(r.body.source, 'agent_connector');
  assert.equal(r.body.changes_since, undefined);
});
