// The win-loss report fits in one agent answer (GET-1889): the largest parts on request, one section
// at a time. Run: node --test apps/mcp/tests/winLossShape.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { shapeWinLoss, WIN_LOSS_DEALS } from '../src/metricsTools.js';

const report = () => ({
  kind: 'win_loss', as_of: '2026-12-09', headline: 'Lost 36, won 10', supports: { wins_by_source: true },
  primary_reasons: { total: 36 }, wins_by_source: { total: 10, known: 10 },
  deals: Array.from({ length: 40 }, (_, i) => ({ deal_id: `d${i}` })), paths: [{ a: 1 }], traces: [{ b: 2 }], competitors: { losses_by_competitor: [] },
});

test('by default the report comes without paths and traces, with the newest deals, and says how to get the rest', () => {
  const r = shapeWinLoss(report());
  assert.equal(r.paths, undefined);
  assert.equal(r.traces, undefined);
  assert.equal(r.deals.length, WIN_LOSS_DEALS);
  assert.equal(r.deals[0].deal_id, 'd0');
  assert.deepEqual(r.wins_by_source, { total: 10, known: 10 });
  assert.match(r.left_out.paths, /section: "paths"/);
  assert.match(r.left_out.deals, /15 older deals.*all 40/);
});

test('a section comes whole, with the headline, and nothing else', () => {
  const r = shapeWinLoss(report(), 'wins_by_source');
  assert.deepEqual(Object.keys(r).sort(), ['as_of', 'headline', 'kind', 'supports', 'wins_by_source']);
  assert.equal(shapeWinLoss(report(), 'deals').deals.length, 40);
});

test('an error passes through untouched', () => {
  const e = { ok: false, error: 'no_pipeline_history' };
  assert.equal(shapeWinLoss(e), e);
});
