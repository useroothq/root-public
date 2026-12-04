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

// ICP-04 (GET-1680): retention and expansion inside vs outside the ICP, where renewals, churn or billing exist.
const churned = (a, o = {}) => deal(a, { stage: 'churned', name: 'Churn', close_date: ago(40), ...o });
const customersWon = () => [...fit, ...bad].map(a => won(a.id, { close_date: ago(300) }));

test('ICP-04: retention and expansion inside the ICP against outside, from renewals, churn and subscriptions', () => {
  const deals = [
    ...customersWon(),
    churned('fit0'), won('fit1', { name: 'Fernpoint expansion 2026' }),
    churned('bad0'), lost('bad1', { name: 'Harborline renewal' }), won('bad3', { name: 'Lumen expansion' }),
  ];
  const s = { ...snap(deals, [...fit, ...bad]), subscriptions: [{ account_id: 'bad2', status: 'canceled' }, { account_id: 'fit2', status: 'active' }] };
  const r = by(runChecks(s, { now: NOW }))['ICP-04'];
  assert.equal(r.status, 'ok');
  assert.equal(r.rag, 'green');
  assert.equal(r.eligible, 12);
  assert.equal(r.extra.n_inside, 6);
  assert.equal(r.extra.retention_inside, 5 / 6);
  assert.equal(r.extra.retention_outside, 3 / 6);
  assert.equal(r.extra.expansion_inside, 1 / 6);
  assert.equal(r.extra.expansion_outside, 1 / 6);
  assert.match(r.finding, /83% of customers inside the ICP stayed, against 50% outside/);
  assert.match(r.extra.definition, /churned/);
});

test('ICP-04: red when customers inside the ICP churn more than the rest', () => {
  const deals = [...customersWon(), churned('fit0'), churned('fit1'), churned('fit2'), churned('bad0')];
  assert.equal(by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-04'].rag, 'red');
});

test('ICP-04: no renewals, churn or billing in the CRM is not assessed, said plainly', () => {
  const r = by(runChecks(snap(customersWon(), [...fit, ...bad]), { now: NOW }))['ICP-04'];
  assert.equal(r.status, 'not_assessed');
  assert.match(r.reason, /no renewal or expansion deals, no churned deals and no subscriptions/i);
  const few = by(runChecks(snap([won('fit0'), churned('fit0'), won('bad0')], [...fit, ...bad]), { now: NOW }))['ICP-04'];
  assert.equal(few.status, 'not_assessed');
  assert.match(few.reason, /Too few customers/);
});

// ICP-07 (GET-1680): the quarterly drift reading.
test('ICP-07: won deals last quarter outside the ICP, against the 18 months before', () => {
  const deals = [
    won('fit0', { close_date: ago(30) }), won('bad0', { close_date: ago(20) }), won('bad1', { close_date: ago(10) }), won('bad2', { close_date: ago(60) }),
    ...['fit1', 'fit2', 'fit3', 'fit4', 'fit5', 'fit0'].map((a, i) => won(a, { close_date: ago(200 + i * 40) })), won('bad3', { close_date: ago(400) }),
    won('bad4', { close_date: ago(900) }),
  ];
  const r = by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-07'];
  assert.equal(r.status, 'ok');
  assert.equal(r.rag, 'red');
  assert.equal(r.eligible, 4);
  assert.equal(r.affected, 3);
  assert.equal(r.extra.share_outside_quarter, 3 / 4);
  assert.equal(r.extra.share_outside_before, 1 / 7);
  assert.equal(r.extra.n_before, 7, 'wins older than 18 months before the quarter are left out');
  assert.match(r.finding, /3 of 4 deals won in the last 3 months were outside the ICP \(75%\), against 14% in the 18 months before/);
});

test('ICP-07: steady is green; too few wins in the quarter is not assessed', () => {
  const before = ['fit1', 'fit2', 'fit3', 'fit4', 'bad3'].map((a, i) => won(a, { close_date: ago(200 + i * 30) }));
  const steady = [won('fit0', { close_date: ago(10) }), won('fit1', { close_date: ago(20) }), won('fit2', { close_date: ago(30) }), ...before];
  assert.equal(by(runChecks(snap(steady, [...fit, ...bad]), { now: NOW }))['ICP-07'].rag, 'green');
  const thin = [won('bad0', { close_date: ago(10) }), ...before];
  assert.match(by(runChecks(snap(thin, [...fit, ...bad]), { now: NOW }))['ICP-07'].reason, /Too few deals won in the last 3 months/);
});

test('ICP-04: a customer whose only deal sits at churned still counts as a customer that churned', () => {
  const onlyChurned = [...fit, ...bad].map(a => churned(a.id));
  const deals = [...onlyChurned.slice(0, 2), ...customersWon().slice(2, 6), ...onlyChurned.slice(6, 7), ...customersWon().slice(7)];
  const r = by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-04'];
  assert.equal(r.eligible, 12);
  assert.equal(r.extra.retention_inside, 4 / 6);
  assert.equal(r.extra.retention_outside, 5 / 6);
});

test('ICP-04: customers with no churn recorded on either side is not assessed, not a verdict', () => {
  const deals = [...customersWon(), won('fit1', { name: 'Fernpoint renewal' })];
  const r = by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-04'];
  assert.equal(r.status, 'not_assessed');
  assert.match(r.reason, /No customer churn is recorded/);
});

test('ICP-04: subscriptions on companies outside the snapshot do not count as billing', () => {
  const s = { ...snap(customersWon(), [...fit, ...bad]), subscriptions: [{ account_id: 'elsewhere', status: 'canceled' }] };
  assert.match(by(runChecks(s, { now: NOW }))['ICP-04'].reason, /no subscriptions on companies/);
});

test('ICP-04: a lost upsell is not churn; a lost renewal is, even with no won deal in the CRM', () => {
  const deals = [
    ...customersWon().filter(d => d.account_id !== 'bad5'),
    lost('fit0', { name: 'Fernpoint upsell' }), lost('fit1', { name: 'Fernpoint expansion' }),
    lost('bad5', { name: 'Harborline renewal 2026' }), churned('bad0'),
  ];
  const r = by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-04'];
  assert.equal(r.extra.n_inside, 6);
  assert.equal(r.extra.n_outside, 6, 'the company with only a lost renewal was a customer');
  assert.equal(r.extra.retention_inside, 1);
  assert.equal(r.extra.retention_outside, 4 / 6);
});

test('ICP-04: a plain renewal won is retention, not expansion', () => {
  const deals = [...customersWon(), won('fit1', { name: 'Fernpoint renewal' }), won('fit2', { name: 'Lumen upsell' }), churned('bad0')];
  const r = by(runChecks(snap(deals, [...fit, ...bad]), { now: NOW }))['ICP-04'];
  assert.equal(r.extra.expansion_inside, 1 / 6);
  assert.match(r.extra.definition, /as first synced/);
});
