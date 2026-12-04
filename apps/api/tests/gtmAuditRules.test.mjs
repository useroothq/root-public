// GET-1670: the GTM audit's check register. Pure rules over a snapshot; an invented company
// (Harborline's portal) with planted problems, the way a benchmark plants them. No database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES, RUBRIC_VERSION, AREAS, runChecks, scorecard } from '../src/lib/gtmAudit/rules.mjs';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const ahead = (d) => new Date(NOW + d * DAY).toISOString();

let n = 0;
const deal = (o = {}) => ({
  id: `d${++n}`, name: `Deal ${n}`, amount: 20000, currency: 'USD', pipeline_id: 'p1', stage: 'discovery', stage_label: 'Discovery',
  close_date: ahead(30), opened_at: ago(40), owner_id: 'o1', account_id: `a${n}`, lost_reason: null, archived: false,
  last_touch_at: ago(3), ...o,
});
const account = (id, o = {}) => ({ id, name: `Account ${id}`, domain: `${id}.example`, owner_id: 'o1', archived: false, icp_score: 80, ...o });

function snapshot(deals, { accounts, history = [] } = {}) {
  return {
    as_of: new Date(NOW).toISOString(), source: 'warehouse',
    deals, stage_history: history,
    accounts: accounts ?? deals.map(d => account(d.account_id)),
  };
}

const byId = (results) => Object.fromEntries(results.map(r => [r.id, r]));

test('every rule has an id, a version, an area, a severity, thresholds and a plain title', () => {
  assert.ok(RUBRIC_VERSION);
  const ids = new Set();
  for (const r of RULES) {
    assert.match(r.id, /^[A-Z]+-\d\d$/, r.id);
    assert.ok(!ids.has(r.id), `duplicate ${r.id}`); ids.add(r.id);
    assert.ok(Number.isInteger(r.version) && r.version >= 1, r.id);
    assert.ok(AREAS.some(a => a.area === r.area && !a.not_checked), r.id);
    assert.ok(['high', 'medium', 'low'].includes(r.severity), r.id);
    assert.ok(r.thresholds.yellow < r.thresholds.red, r.id);
    assert.ok(r.title.length > 10 && !/—/.test(r.title), r.id);
  }
});

test('a clean pipeline passes everything it can assess', () => {
  const deals = Array.from({ length: 10 }, () => deal());
  const res = byId(runChecks(snapshot(deals), { now: NOW }));
  for (const r of Object.values(res)) {
    if (r.status !== 'ok') continue;
    assert.equal(r.affected, 0, `${r.id} found ${r.affected} in a clean pipeline`);
    assert.equal(r.rag, 'green', r.id);
  }
});

test('planted problems are found, counted against the eligible population, with sample ids', () => {
  const deals = [
    ...Array.from({ length: 6 }, () => deal()),
    deal({ name: 'Past date', close_date: ago(10) }),
    deal({ name: 'Past date 2', close_date: ago(40) }),
    deal({ name: 'No amount', amount: null }),
    deal({ name: 'No owner', owner_id: null }),
    deal({ name: 'No account', account_id: null }),
    deal({ name: 'Lost no reason', stage: 'closed_lost', stage_label: 'Closed lost', close_date: ago(20) }),
    deal({ name: 'Lost with reason', stage: 'closed_lost', stage_label: 'Closed lost', close_date: ago(20), lost_reason: 'Budget' }),
  ];
  const res = byId(runChecks(snapshot(deals), { now: NOW }));
  assert.equal(res['PIPE-02'].eligible, 11, 'open deals only');
  assert.equal(res['PIPE-02'].affected, 2);
  assert.equal(res['PIPE-02'].rate, 2 / 11);
  assert.deepEqual(res['PIPE-02'].samples.map(s => s.name).sort(), ['Past date', 'Past date 2']);
  assert.equal(res['PIPE-03'].affected, 1);
  assert.equal(res['PIPE-04'].eligible, 2);
  assert.equal(res['PIPE-04'].affected, 1);
  assert.equal(res['DQ-01'].affected, 1);
  assert.equal(res['DQ-02'].affected, 1);
});

test('zero eligible is not applicable, never 100% and never a finding', () => {
  const deals = Array.from({ length: 3 }, () => deal());
  const res = byId(runChecks(snapshot(deals), { now: NOW }));
  assert.equal(res['PIPE-04'].status, 'not_applicable', 'no closed-lost deals');
  assert.equal(res['PIPE-04'].rate, null);
  assert.equal(res['PIPE-04'].rag, null);
});

test('stale is judged against the workspace, and not assessed when no activity reaches the deals', () => {
  const fresh = Array.from({ length: 8 }, () => deal({ last_touch_at: ago(5) }));
  const stale = [deal({ name: 'Quiet', last_touch_at: ago(120), amount: 100000 })];
  const res = byId(runChecks(snapshot([...fresh, ...stale]), { now: NOW }));
  assert.equal(res['PIPE-01'].affected, 1);
  assert.equal(res['PIPE-01'].extra.affected_value_share, 100000 / (8 * 20000 + 100000), 'value share reported beside the count');

  const blind = Array.from({ length: 5 }, () => deal({ last_touch_at: null }));
  const r2 = byId(runChecks(snapshot(blind), { now: NOW }));
  assert.equal(r2['PIPE-01'].status, 'not_assessed');
  assert.match(r2['PIPE-01'].reason, /activity/);
});

test('deals stuck in a stage are measured against that stage\'s own median, from history', () => {
  const history = [];
  const deals = [];
  // Ten past deals passed through Negotiation in about 10 days each.
  for (let i = 0; i < 10; i++) {
    const id = `h${i}`;
    history.push({ deal_id: id, stage: 'negotiation', stage_label: 'Negotiation', changed_at: ago(200 + i * 5) });
    history.push({ deal_id: id, stage: 'closed_won', stage_label: 'Won', changed_at: ago(190 + i * 5) });
  }
  // One open deal has sat in Negotiation for 60 days; one for 5.
  const stuck = deal({ name: 'Stuck', stage: 'negotiation', stage_label: 'Negotiation' });
  const moving = deal({ name: 'Moving', stage: 'negotiation', stage_label: 'Negotiation' });
  history.push({ deal_id: stuck.id, stage: 'negotiation', stage_label: 'Negotiation', changed_at: ago(60) });
  history.push({ deal_id: moving.id, stage: 'negotiation', stage_label: 'Negotiation', changed_at: ago(5) });
  deals.push(stuck, moving);
  const res = byId(runChecks(snapshot(deals, { history }), { now: NOW }));
  assert.equal(res['PIPE-06'].status, 'ok');
  assert.deepEqual(res['PIPE-06'].samples.map(s => s.name), ['Stuck']);
});

test('one owner holding most of the stale deals is a pattern, said with both shares', () => {
  const deals = [
    ...Array.from({ length: 6 }, () => deal({ owner_id: 'o1' })),
    ...Array.from({ length: 6 }, () => deal({ owner_id: 'o2' })),
    ...Array.from({ length: 4 }, () => deal({ owner_id: 'o2', last_touch_at: ago(150) })),
    deal({ owner_id: 'o1', last_touch_at: ago(150) }),
  ];
  const res = byId(runChecks(snapshot(deals), { now: NOW }));
  assert.equal(res['PIPE-07'].extra.owner_id, 'o2');
  assert.equal(res['PIPE-07'].extra.share_of_stale, 4 / 5);
  assert.ok(res['PIPE-07'].affected > 0);
});

test('won deals logged at signature: created within a day of closing', () => {
  const deals = [
    deal({ name: 'Logged on close', stage: 'closed_won', opened_at: ago(10), close_date: ago(10) }),
    deal({ name: 'Real cycle', stage: 'closed_won', opened_at: ago(90), close_date: ago(10) }),
  ];
  const res = byId(runChecks(snapshot(deals), { now: NOW }));
  assert.equal(res['PROC-04'].eligible, 2);
  assert.deepEqual(res['PROC-04'].samples.map(s => s.name), ['Logged on close']);
});

test('duplicate companies are candidates by shared domain, never confirmed duplicates', () => {
  const accounts = [account('a1', { domain: 'fernpoint.example' }), account('a2', { domain: 'www.Fernpoint.example' }), account('a3'), account('a4', { domain: null })];
  const res = byId(runChecks(snapshot([deal({ account_id: 'a1' })], { accounts }), { now: NOW }));
  assert.equal(res['DQ-03'].eligible, 3, 'accounts with a domain');
  assert.equal(res['DQ-03'].affected, 2);
  assert.match(res['DQ-03'].title, /candidate/i);
  assert.equal(res['DQ-04'].affected, 1, 'no domain');
});

test('renewals in a new-business pipeline: by name, only where the pipeline is mostly new business', () => {
  const deals = [
    ...Array.from({ length: 8 }, () => deal({ pipeline_id: 'nb' })),
    deal({ name: 'Harborline renewal 2027', pipeline_id: 'nb' }),
    ...Array.from({ length: 3 }, (_, i) => deal({ name: `Renewal ${i}`, pipeline_id: 'ren' })),
  ];
  const res = byId(runChecks(snapshot(deals), { now: NOW }));
  assert.deepEqual(res['PIPE-05'].samples.map(s => s.name), ['Harborline renewal 2027'], 'a renewals pipeline is not a finding');
});

test('the scorecard: one row per area, worst assessed rule decides the colour, rates never summed', () => {
  const deals = [...Array.from({ length: 4 }, () => deal()), deal({ close_date: ago(5) }), deal({ close_date: ago(5) })];
  const results = runChecks(snapshot(deals), { now: NOW });
  const sc = scorecard(results);
  const pipe = sc.find(a => a.area === 'pipeline');
  assert.equal(pipe.rag, 'red', '2 of 6 open deals past their close date');
  assert.ok(pipe.hygiene_score >= 0 && pipe.hygiene_score <= 100);
  assert.ok(!('total_rate' in pipe));
  assert.match(pipe.headline, /2 of 6/);
});

test('every area gets a row; one no check covers says not checked, never green', () => {
  const sc = scorecard(runChecks(snapshot([deal()]), { now: NOW }));
  assert.deepEqual(sc.map(a => a.area), AREAS.map(a => a.area));
  const lead = sc.find(a => a.area === 'lead_flow');
  assert.equal(lead.rag, null);
  assert.match(lead.not_checked, /not checked yet/);
  assert.ok(!sc.find(a => a.area === 'pipeline').not_checked);
});

test('activity capture: open deals with nothing linked', () => {
  const deals = [deal(), deal(), deal(), deal(), deal({ last_touch_at: null })];
  const r = runChecks(snapshot(deals), { now: NOW }).find(x => x.id === 'ACT-01');
  assert.equal(r.affected, 1);
  assert.equal(r.rag, 'yellow');
});
