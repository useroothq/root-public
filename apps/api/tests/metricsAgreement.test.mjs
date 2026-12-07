// The semantic layer (GET-1660): every report that shows a win rate shows the SAME win rate for
// the same deals. Before the registry, the win/loss page said 30% and the win/loss report 50%
// for one quarter, because one counted no-decision deals and the other did not.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { winRate } from '@useroothq/core';
import { metricsOf, monthlyWinRate } from '../src/lib/winLossPage.mjs';
import { buildWinLossPayload } from '../src/lib/winLoss.mjs';

const at = '2026-10-10T00:00:00Z';
const deal = (outcome, i) => ({ id: `d${i}`, entity_id: `e${i}`, deal_id: `d${i}`, outcome, opened_at: '2026-09-01T00:00:00Z', closed_at: at, value_usd: 1000 });
const DEALS = [...['won', 'won', 'won', 'lost', 'lost', 'lost', 'no_decision', 'no_decision', 'no_decision', 'no_decision']].map(deal);
const EXPECTED = winRate({ won: 3, lost: 3, no_decision: 4 }).value_pct;

test('the win/loss page agrees with the registry', () => {
  assert.equal(metricsOf(DEALS).win_rate, EXPECTED);
  assert.equal(monthlyWinRate(DEALS, new Date('2026-10-20T00:00:00Z')).at(-1).win_rate, EXPECTED);
});

// The smallest Supabase stand-in buildWinLossPayload needs: every table answers with no rows
// except deal_outcomes, so only the headline is computed.
function fakeSupabase({ metricsFile = null } = {}) {
  const chain = (rows) => {
    const q = { then: (res, rej) => Promise.resolve({ data: rows, error: null }).then(res, rej) };
    for (const m of ['select', 'eq', 'neq', 'gte', 'lte', 'lt', 'gt', 'in', 'order', 'range', 'limit', 'not', 'is', 'or', 'contains', 'overlaps', 'filter', 'match', 'like', 'ilike', 'textSearch'])
      q[m] = () => q;
    q.maybeSingle = () => Promise.resolve({ data: null, error: null });
    q.single = () => Promise.resolve({ data: null, error: null });
    return q;
  };
  let served = false;
  return { from: (t) => {
    if (t === 'workspace_context_files') { const q = chain([]); q.maybeSingle = () => Promise.resolve({ data: metricsFile ? { body: metricsFile } : null, error: null }); return q; }
    if (t !== 'deal_outcomes') return chain([]);
    const rows = served ? [] : DEALS; served = true; // pageAll stops on a short page
    return chain(rows);
  } };
}

// The ledger build reads deal_outcomes too; this stand-in serves its rows once, to the report.
const noLedger = async () => {};

test('the win/loss report agrees with the registry', async () => {
  const p = await buildWinLossPayload(fakeSupabase(), 'w1', { months: 120, ledger: noLedger });
  assert.equal(p.headline.win_rate_pct, EXPECTED);
});

test('a workspace that leaves no-decision out gets that win rate in the report and on the page', async () => {
  const file = '---\nno_decision_counts_as_loss: false\n---\n# Metrics\n';
  const p = await buildWinLossPayload(fakeSupabase({ metricsFile: file }), 'w1', { months: 120, ledger: noLedger });
  const settings = { no_decision_counts_as_loss: false };
  assert.equal(p.headline.win_rate_pct, 50);
  assert.equal(metricsOf(DEALS, settings).win_rate, 50);
});
