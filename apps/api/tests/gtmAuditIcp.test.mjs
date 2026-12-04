// GET-1680 / GET-1670: the ICP checks of the audit register. Invented accounts; no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runChecks, scorecard } from '../src/lib/gtmAudit/rules.mjs';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
let n = 0;
const deal = (account_id, o = {}) => ({ id: `d${++n}`, name: `Deal ${n}`, amount: 10000, stage: 'discovery', close_date: ago(-20), opened_at: ago(60), owner_id: 'o', account_id, last_touch_at: ago(2), archived: false, ...o });
const acct = (id, icp_score) => ({ id, name: id, domain: `${id}.example`, owner_id: 'o', archived: false, icp_score });
const won = (a, o = {}) => deal(a, { stage: 'closed_won', close_date: ago(30), ...o });
const lost = (a, o = {}) => deal(a, { stage: 'closed_lost', close_date: ago(30), lost_reason: 'x', ...o });
const by = (rs) => Object.fromEntries(rs.map(r => [r.id, r]));
const snap = (deals, accounts, icp = { written: true, thresholds: { tier_1: 85, tier_2: 70, tier_3: 50 } }) =>
  ({ as_of: new Date(NOW).toISOString(), source: 'warehouse', deals, accounts, stage_history: [], icp });

const fit = Array.from({ length: 6 }, (_, i) => acct(`fit${i}`, 80));
const bad = Array.from({ length: 6 }, (_, i) => acct(`bad${i}`, 30));

test('ICP-01: no written ICP is a red finding; unknown is not assessed', () => {
  assert.equal(by(runChecks(snap([], fit, { written: false }), { now: NOW }))['ICP-01'].rag, 'red');
  assert.equal(by(runChecks(snap([], fit, { written: true }), { now: NOW }))['ICP-01'].rag, 'green');
  assert.equal(by(runChecks(snap([], fit, { written: null }), { now: NOW }))['ICP-01'].status, 'not_assessed');
});

test('ICP-02: won deals in the last 18 months at companies outside the ICP, with the value share', () => {
  const deals = [won('fit0', { amount: 30000 }), won('fit1'), won('bad0', { amount: 20000 }), won('bad1', { close_date: ago(800) })];
  const r = by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-02'];
  assert.equal(r.eligible, 3, 'the old win is outside the window');
  assert.equal(r.affected, 1);
  assert.equal(r.extra.value_share, 20000 / 60000);
});

test('ICP-03: win rate inside vs outside the ICP, and red when the ICP does not win more', () => {
  // Inside: 3 won, 3 lost = 50%. Outside: 4 won, 2 lost = 66.7%.
  const deals = [
    ...['fit0', 'fit1', 'fit2'].map(a => won(a)), ...['fit3', 'fit4', 'fit5'].map(a => lost(a)),
    ...['bad0', 'bad1', 'bad2', 'bad3'].map(a => won(a)), ...['bad4', 'bad5'].map(a => lost(a)),
  ];
  const r = by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-03'];
  assert.equal(r.status, 'ok');
  assert.equal(r.rag, 'red');
  assert.equal(r.extra.win_rate_inside, 0.5);
  assert.equal(r.extra.n_inside, 6);
  assert.match(r.finding, /50% inside the ICP/);
});

test('ICP-03: too few decided deals on either side is not assessed, not a verdict', () => {
  const deals = [won('fit0'), lost('bad0')];
  assert.equal(by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-03'].status, 'not_assessed');
});

test('ICP-05 and ICP-06: unscored companies with open deals, and open pipeline in bad-fit companies', () => {
  const unscored = acct('new1', null);
  const deals = [deal('fit0'), deal('fit1'), deal('bad0', { amount: 50000 }), deal('new1')];
  const r = by(runChecks(snap(deals, [...fit, ...bad, unscored]), { now: NOW }));
  assert.equal(r['ICP-05'].eligible, 4);
  assert.equal(r['ICP-05'].affected, 1);
  assert.equal(r['ICP-06'].eligible, 3, 'scored companies only');
  assert.equal(r['ICP-06'].affected, 1);
  assert.equal(r['ICP-06'].extra.value_share, 50000 / 70000);
});

test('the ICP area appears first on the scorecard', () => {
  const sc = scorecard(runChecks(snap([], fit), { now: NOW }));
  assert.equal(sc[0].area, 'icp');
});
