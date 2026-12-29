// The audit's ICP area carries each ICP criterion judged by the closed deals (GET-1680).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runGtmAudit } from '../src/lib/gtmAudit/index.mjs';
import { loadIcpCriteria } from '../src/lib/gtmAudit/icpCriteria.mjs';

const NOW = Date.parse('2026-12-03T12:00:00Z');
const empty = { source: 'warehouse', as_of: '2026-12-03T12:00:00Z', deals: [], accounts: [], stage_history: [] };

// A supabase stand-in that answers the one read loadIcpCriteria makes: the ICP's text.
const db = (body) => ({
  from: () => ({ select: () => ({ eq: () => ({ eq: async () => ({ data: body == null ? [] : [{ body, status: 'live' }] }) }) }) }),
});

const model = async () => ({
  has_model: true,
  calibration: { resolved: 14, won: 8, lost: 6, won_usd: 200000 },
  signals: [
    { key: 'ind_saas', label: 'Vertical SaaS', weight: 20, fires: 10, hits: 2, lift: 0.5, won_usd: 20000 },
    { key: 'revops', label: 'Has a RevOps owner', weight: 15, fires: 9, hits: 7, lift: 2.4, added_in: 'v3' },
    { key: 'hubspot', label: 'On HubSpot', weight: 10, fires: 12, hits: 8, lift: 1.8, added_in: 'v3' },
  ],
});

test('each criterion comes back judged, and a learned signal the ICP text already names counts as in the ICP', async () => {
  const out = await loadIcpCriteria(db('# ICP\nVertical SaaS teams on HubSpot.'), 'ws', { model });
  assert.equal(out.decided, 14);
  assert.equal(out.min_deals, 5);
  assert.match(out.definition, /lift is the win rate where it fired over the win rate where it did not/);
  const by = Object.fromEntries(out.criteria.map(r => [r.label, r]));
  assert.deepEqual([by['Vertical SaaS'].verdict, by['Vertical SaaS'].call, by['Vertical SaaS'].won, by['Vertical SaaS'].lost], ['contradicted', 'drop', 2, 8]);
  assert.deepEqual([by['Vertical SaaS'].win_rate_pct, by['Vertical SaaS'].won_usd, by['Vertical SaaS'].won_revenue_share_pct, by['Vertical SaaS'].change], [20, 20000, 10, 'drop'], 'evidence per criterion, from the registry');
  assert.equal(out.won_usd, 200000);
  assert.match(out.definitions.win_rate_pct, /won or lost/);
  assert.match(out.definitions.won_revenue_share_pct, /won revenue|won deal/);
  assert.deepEqual([by['Has a RevOps owner'].verdict, by['Has a RevOps owner'].in_icp], ['new', false]);
  assert.deepEqual([by['On HubSpot'].verdict, by['On HubSpot'].in_icp], ['confirmed', true], 'the text names it');
});

test('no model yet: not assessed, with what would assess it', async () => {
  const out = await loadIcpCriteria(db(null), 'ws', { model: async () => ({ has_model: false, signals: [] }) });
  assert.match(out.not_assessed, /set the ICP in the GTM Brain/);
});

test('the ICP area of the audit carries the criteria; another area does not; a failure never fails the audit', async () => {
  const criteria = { criteria: [{ label: 'Vertical SaaS', verdict: 'confirmed' }] };
  const icp = await runGtmAudit(null, 'ws', { now: NOW, area: 'icp', load: async () => empty, store: { loadIcpCriteria: async () => criteria } });
  assert.deepEqual(icp.icp_criteria, criteria);
  assert.ok(icp.scorecard.length >= 1);
  const pipe = await runGtmAudit(null, 'ws', { now: NOW, area: 'pipeline', load: async () => empty, store: { loadIcpCriteria: async () => criteria } });
  assert.equal(pipe.icp_criteria, undefined);
  const broken = await runGtmAudit(null, 'ws', { now: NOW, area: 'icp', load: async () => empty, store: { loadIcpCriteria: async () => { throw new Error('down'); } } });
  assert.match(broken.icp_criteria.not_assessed, /could not be read/);
});

test('the ICP area also carries the written ICP against the wins (GET-1858); a failure never fails the audit', async () => {
  const written = { path: 'brain/icp/core.md', written_at: '2025-11-03', criteria: [{ key: 'size', meets: 1, misses: 9, unknown: 0 }], summary: ['Company size: ...'] };
  const icp = await runGtmAudit(null, 'ws', { now: NOW, area: 'icp', load: async () => empty, store: { loadIcpCriteria: async () => ({}), loadWrittenIcpReview: async () => written } });
  assert.deepEqual(icp.icp_written, written);
  const pipe = await runGtmAudit(null, 'ws', { now: NOW, area: 'pipeline', load: async () => empty, store: { loadIcpCriteria: async () => ({}), loadWrittenIcpReview: async () => written } });
  assert.equal(pipe.icp_written, undefined);
  const broken = await runGtmAudit(null, 'ws', { now: NOW, area: 'icp', load: async () => empty, store: { loadIcpCriteria: async () => ({}), loadWrittenIcpReview: async () => { throw new Error('down'); } } });
  assert.match(broken.icp_written.not_assessed, /could not be read/);
});
