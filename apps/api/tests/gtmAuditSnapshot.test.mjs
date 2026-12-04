// GET-1670: the warehouse snapshot and the audit as a report kind. Pure: no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildSnapshot, rowsToObjects } from '../src/lib/gtmAudit/snapshot.mjs';
import { auditSnapshot } from '../src/lib/gtmAudit/index.mjs';
import { readReport, REPORT_KINDS } from '../src/routes/v2/report.mjs';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();

test('sql rows become objects by column', () => {
  assert.deepEqual(rowsToObjects({ ok: true, columns: ['a', 'b'], rows: [[1, 2]] }), [{ a: 1, b: 2 }]);
  assert.deepEqual(rowsToObjects({ ok: false }), []);
});

test("a deal's last touch is its own, its company's, the company's people's and its roster's, whichever is latest", () => {
  const snap = buildSnapshot({
    now: NOW,
    dealRows: [
      { entity_id: 'deal1', name: 'Harborline expansion', stage: 'discovery', account_entity_id: 'co1', amount: '12000' },
      { entity_id: 'deal2', name: 'Fernpoint pilot', stage: 'discovery', account_entity_id: 'co2' },
      { entity_id: 'deal3', name: 'Lumen Labs', stage: 'discovery', account_entity_id: 'co3' },
    ],
    observations: [
      { entity_id: 'p1', property: 'interaction.meeting_held', observed_at: ago(4) },     // works at co1
      { entity_id: 'co1', property: 'interaction.email_received', observed_at: ago(20) },
      { entity_id: 'p2', property: 'interaction.call_made', observed_at: ago(9) },        // on deal2's roster
      { entity_id: 'p1', property: 'interaction.email_opened', observed_at: ago(1) },     // an open pixel is not a touch
    ],
    worksAt: [{ from_entity_id: 'p1', to_entity_id: 'co1' }],
    stakeholders: [{ from_entity_id: 'p2', to_entity_id: 'deal2' }],
  });
  const by = Object.fromEntries(snap.deals.map(d => [d.id, d]));
  assert.equal(by.deal1.last_touch_at, ago(4));
  assert.equal(by.deal1.amount, 12000);
  assert.equal(by.deal2.last_touch_at, ago(9));
  assert.equal(by.deal3.last_touch_at, null, 'no activity is null, not "long ago"');
});

test('the audit says what it read, scores each area, and lists what it does not check yet', () => {
  const snap = buildSnapshot({
    now: NOW, caveats: ['x'],
    dealRows: [{ entity_id: 'd1', name: 'A', stage: 'discovery', close_date: ago(3), amount: 100, owner_id: 'o', account_entity_id: 'c1' }],
    accountRows: [{ entity_id: 'c1', name: 'C', domain: 'c.example', owner_id: 'o' }],
  });
  const a = auditSnapshot(snap, { now: NOW });
  assert.ok(a.rubric_version);
  assert.deepEqual(a.snapshot.counts, { deals: 1, open_deals: 1, companies: 1, stage_history_rows: 0 });
  assert.deepEqual(a.snapshot.caveats, ['x']);
  assert.deepEqual(a.scorecard.slice(0, 4).map(s => s.area), ['icp', 'pipeline', 'process', 'data_hygiene']);
  assert.ok(a.scorecard.some(s => s.not_checked), 'areas no check covers are listed as not checked');
  assert.equal(a.results.find(r => r.id === 'PIPE-02').affected, 1);
  assert.ok(a.not_yet_checked.length > 0);
});

test('reports serves the audit, one area when asked, and refuses an unknown area', async () => {
  assert.ok(REPORT_KINDS.includes('audit'));
  const seen = [];
  const builders = { audit: async (s, ws, opts) => { seen.push(opts); return { rubric_version: 'v', results: [] }; } };
  const scope = { member: null, book: null, hidden: ['x'] };
  const r = await readReport('audit', { area: 'pipeline' }, { supabase: {}, workspaceId: 'ws', builders, scope, now: 0 });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.params, { area: 'pipeline' });
  assert.equal(seen[0].area, 'pipeline');
  assert.equal(seen[0].scope, scope, 'the warehouse is read with the caller\'s SQL scope');
  const bad = await readReport('audit', { area: 'vibes' }, { supabase: {}, workspaceId: 'ws', builders });
  assert.equal(bad.status, 400);
});

test('each company carries its latest ICP score, and the snapshot says whether an ICP is written', () => {
  const snap = buildSnapshot({
    now: NOW,
    accountRows: [{ entity_id: 'c1', name: 'Harborline' }, { entity_id: 'c2', name: 'Fernpoint' }],
    icpPredictions: [
      { entity_id: 'c1', predicted_value: { score: 82 }, predicted_at: ago(1) },
      { entity_id: 'c1', predicted_value: { score: 40 }, predicted_at: ago(90) },
    ],
    icpWritten: false,
    tierThresholds: { tier_1: 90, tier_2: 75, tier_3: 60 },
  });
  assert.equal(snap.accounts[0].icp_score, 82, 'newest score wins');
  assert.equal(snap.accounts[1].icp_score, null);
  assert.deepEqual(snap.icp, { written: false, thresholds: { tier_1: 90, tier_2: 75, tier_3: 60 } });
});

test('subscriptions on companies ride on the snapshot with their status, for ICP-04 (GET-1680)', () => {
  const snap = buildSnapshot({
    now: NOW,
    accountRows: [{ entity_id: 'c1', name: 'Harborline' }],
    subscriptionRows: [
      { entity_id: 'c1', property: 'subscription.101', value: { hs_status: 'Canceled', hs_name: 'Lumen Pro' } },
      { entity_id: 'c1', property: 'subscription.102', value: { hs_status: 'active' } },
      { entity_id: null, property: 'subscription.103', value: { hs_status: 'active' } },
    ],
  });
  assert.deepEqual(snap.subscriptions, [{ account_id: 'c1', status: 'canceled' }, { account_id: 'c1', status: 'active' }]);
  assert.deepEqual(buildSnapshot({ now: NOW }).subscriptions, []);
});
