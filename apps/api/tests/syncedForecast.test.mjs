// The forecast with a CRM synced to Root (GET-1787): the CRM's deals as the CRM holds them, weighed by the
// same forecastFromSnapshot the agent's snapshot uses, so one portal gives one number by either path.
//
// Run: node --test apps/api/tests/syncedForecast.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forecastFromSnapshot } from '../src/lib/agentCrm.mjs';
import { syncedDealsSnapshot } from '../src/lib/syncedForecast.mjs';
import { validateAgentSnapshot } from '../src/lib/gtmAudit/agentSnapshot.mjs';
import { readReport } from '../src/routes/v2/report.mjs';

const NOW = Date.parse('2026-12-04T12:00:00Z');

// One invented portal, read two ways. HubSpot sends the probability as a long decimal string.
const DEALS = [
  { id: 'w1', name: 'Harborline - New Business', amount: 20000, won: true, close: '2026-10-01' },
  { id: 'w2', name: 'Fernpoint - New Business', amount: 10000, won: true, close: '2026-06-01' },
  { id: 'l1', name: 'Lumen Labs - New Business', amount: 15000, won: false, close: '2026-09-01' },
  { id: 'l2', name: 'Quayside - New Business', amount: 5000, won: false, close: '2026-11-01' },
  { id: 'o1', name: 'Harborline - Expansion', amount: 88000, stage: 'negotiation', label: 'Contract Sent', p: '0.8000000000000000444089209850062616169452667236328125', close: '2026-12-18', category: 'COMMIT' },
  { id: 'o2', name: 'Fernpoint - Platform', amount: 29000, stage: 'demo', label: 'Proposal', p: '0.59999999999999997779553950749686919152736663818359375', close: '2026-12-22', category: 'BEST_CASE' },
  { id: 'o3', name: 'Quayside - Renewal', amount: 24000, stage: 'discovery', label: 'Qualified', p: '0.200000000000000011102230246251565404236316680908203125', close: '2027-02-10', category: 'PIPELINE' },
  { id: 'o4', name: 'Old Mill - Pilot', amount: 14000, stage: 'negotiation', label: 'Contract Sent', p: '0.8000000000000000444089209850062616169452667236328125', close: '2026-11-20' },
  { id: 'o5', name: 'Lumen Labs - Pilot', amount: 12000, stage: 'demo', label: 'Proposal', p: null, close: '2026-12-28' },
];

function warehouseRows() {
  return [
    ...DEALS.map((d) => ({
      entity_id: d.id, crm_id: `hs-${d.id}`, name: d.name, amount: String(d.amount), currency: 'USD',
      stage: d.stage ?? (d.won ? 'closed_won' : 'closed_lost'), stage_label: d.label ?? (d.won ? 'Closed Won' : 'Closed Lost'),
      close_date: `${d.close}T00:00:00Z`, opened_at: '2026-05-01T00:00:00Z', owner_id: '7', archived: false,
      stage_probability: d.p ?? null, forecast_category: d.category ?? null,
      next_step: d.id === 'o1' ? 'Order form to legal\nthen signature' : '', next_step_at: d.id === 'o1' ? '2026-11-30T09:00:00Z' : null,
    })),
    // A deal Root never resolved to an entity is not a row.
    { entity_id: null, crm_id: 'hs-x', name: 'Unresolved', amount: '50000', stage: 'demo', close_date: '2026-12-10T00:00:00Z', stage_probability: '0.6' },
  ];
}

function agentSnapshot() {
  const v = validateAgentSnapshot({
    as_of: '2026-12-04T10:00:00Z',
    deals: DEALS.map((d) => ({
      id: d.id, name: d.name, amount: d.amount, currency: 'USD', close_date: d.close, opened_at: '2026-05-01',
      ...(d.stage ? { stage: d.label, is_closed: false, ...(d.p ? { stage_probability: Number(d.p) } : {}) } : { stage: d.won ? 'won' : 'lost', is_closed: true, is_won: d.won }),
      ...(d.category ? { forecast_category: d.category } : {}),
    })),
  }, { now: NOW });
  assert.equal(v.ok, true, JSON.stringify(v.body));
  return v.snapshot;
}

test('the synced deals are the forecast rows: the deal stage, the CRM probability, the rep call', () => {
  const s = syncedDealsSnapshot(warehouseRows(), { now: NOW });
  assert.equal(s.source, 'crm_sync');
  assert.equal(s.deals.length, DEALS.length, 'the unresolved deal is left out');
  const o1 = s.deals.find((d) => d.id === 'o1');
  assert.equal(o1.stage, 'negotiation');
  assert.equal(o1.stage_label, 'Contract Sent');
  assert.equal(o1.amount, 88000);
  assert.ok(Math.abs(o1.stage_probability - 0.8) < 1e-9);
  assert.equal(o1.forecast_category, 'COMMIT');
  assert.equal(o1.next_step, 'Order form to legal', 'one line');
  assert.equal(s.deals.find((d) => d.id === 'o2').next_step, null, 'an empty step is no step');
  assert.equal(s.deals.find((d) => d.id === 'o5').stage_probability, null);
});

test('synced and snapshot give the same forecast for the same portal', () => {
  const synced = forecastFromSnapshot(syncedDealsSnapshot(warehouseRows(), { now: NOW }), { period: { period: 'quarter' }, now: NOW });
  const agent = forecastFromSnapshot(agentSnapshot(), { period: { period: 'quarter' }, now: NOW });
  assert.equal(synced.expected, agent.expected);
  assert.equal(synced.open_pipeline, agent.open_pipeline);
  assert.equal(synced.deal_count, agent.deal_count);
  assert.deepEqual(synced.deals.map((d) => [d.id, d.p_win, d.p_close, d.contribution]), agent.deals.map((d) => [d.id, d.p_win, d.p_close, d.contribution]));
  assert.deepEqual(synced.past_due.map((d) => d.id), ['o4']);

  // 88000 x 0.8 + 29000 x 0.6 + 12000 x the decided win rate (2 of 4); o3 closes next quarter, o4 is past due.
  assert.equal(synced.expected, Math.round(88000 * 0.8 + 29000 * 0.6 + 12000 * 0.5));
  const o1 = synced.deals.find((d) => d.id === 'o1');
  assert.equal(o1.stage, 'Contract Sent', 'the deal\'s own stage, never its account\'s');
  assert.equal(o1.forecast_category, 'COMMIT');
  assert.equal(synced.deals.find((d) => d.id === 'o5').p_win_basis, 'crm_win_rate');
  assert.equal(synced.basis, 'mixed');
  assert.equal(synced.source, 'crm_sync');
  assert.equal(synced.crm_deals, true);
  assert.match(synced.rows_are, /synced to Root/);
  assert.equal(synced.model_version.endsWith('+crm'), true);
  assert.ok(synced.provenance.caveats.some((c) => /1 of 5 open deals carry no stage probability/.test(c)));
  assert.ok(!synced.provenance.caveats.some((c) => /your own agent sent/.test(c)));
});

test('the route forecasts synced deals, with the changes from the CRM history and the commit split', async () => {
  const asked = [];
  const builders = {
    synced_crm: async () => syncedDealsSnapshot(warehouseRows(), { now: NOW }),
    crm_changes: async (_s, _w, args) => { asked.push(args); return { since: args.since, compared_with: { source: 'crm_history' }, pushed: { count: 0 } }; },
    forecast: async () => { throw new Error('the account forecast is not read when deals are synced'); },
    kept_crm: async () => { throw new Error('never the agent snapshot over a synced CRM'); },
  };
  const r = await readReport('forecast', { period: 'quarter', since: '2026-11-15', commit_evidenced: 'o1', commit_questioned: 'o2' }, { workspaceId: 'ws', now: NOW, builders });
  assert.equal(r.status, 200);
  assert.equal(r.body.source, 'crm_sync');
  assert.equal(r.body.kind, 'forecast');
  assert.equal(r.body.expected, Math.round(88000 * 0.8 + 29000 * 0.6 + 12000 * 0.5));
  assert.equal(asked[0].since, '2026-11-15');
  assert.equal(asked[0].period.end, '2026-12-31T23:59:59.000Z');
  assert.equal(r.body.changes_since.compared_with.source, 'crm_history');
  assert.equal(r.body.commit_split.evidenced.total, 88000);
  assert.equal(r.body.commit_split.worth_questioning.total, 29000);
});

test('with no synced deal the route keeps the account forecast', async () => {
  const r = await readReport('forecast', { period: 'month' }, { workspaceId: 'ws', now: NOW, builders: {
    synced_crm: async () => null,
    forecast: async () => ({ crm_deals: true, expected: 5, rows_are: 'accounts' }),
  } });
  assert.equal(r.body.expected, 5);
});
