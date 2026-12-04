// GET-1747: PIPE-08 (close date moved 2+ times), PIPE-09 (buyer timing later than the close date), the
// pipeline hygiene score pinned on a fixture, and PIPE-11 asked when the pipeline area runs.
// Pure: no database. Invented names only (Harborline, Fernpoint, Lumen, .example domains).
//
// Run: node --test apps/api/tests/gtmAuditPipe0809.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RULES, runChecks, runCounts, scorecard, closeDateMoves } from '../src/lib/gtmAudit/rules.mjs';
import { NOT_COUNTABLE } from '../src/lib/gtmAudit/countPlan.mjs';
import { buildSnapshot, buyerTimingRows } from '../src/lib/gtmAudit/snapshot.mjs';
import { validateAgentSnapshot } from '../src/lib/gtmAudit/agentSnapshot.mjs';
import { STANDING, interviewAudit } from '../src/lib/gtmAudit/interview.mjs';
import { auditSnapshot, runGtmAudit } from '../src/lib/gtmAudit/index.mjs';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const ahead = (d) => new Date(NOW + d * DAY).toISOString();
const day = (iso) => iso.slice(0, 10);

let n = 0;
const deal = (o = {}) => ({ id: `d${++n}`, name: `Harborline ${n}`, amount: 10000, pipeline_id: 'p', stage: 'discovery', stage_label: 'Discovery',
  close_date: ahead(30), opened_at: ago(60), owner_id: 'o1', account_id: 'a1', lost_reason: null, archived: false, last_touch_at: ago(3), ...o });
const byId = (results) => Object.fromEntries(results.map(r => [r.id, r]));
const snap = (deals, extra = {}) => ({ as_of: new Date(NOW).toISOString(), source: 'warehouse', deals, accounts: [], stage_history: [], ...extra });
const moved = (dealId, ...dates) => dates.map((d, i) => ({ deal_id: dealId, close_date: d, changed_at: ago(50 - i * 10) }));

test('a move is a change of day between consecutive entries; the same date written again is not one', () => {
  assert.equal(closeDateMoves([]).moves, 0);
  assert.equal(closeDateMoves(moved('x', '2026-12-10')).moves, 0, 'the first value is not a move');
  assert.equal(closeDateMoves(moved('x', '2026-12-10', '2026-12-10T00:00:00Z', '2026-12-10')).moves, 0);
  const m = closeDateMoves([...moved('x', '2026-12-10', '2026-12-10', '2027-01-15', '2027-02-28')].reverse());
  assert.equal(m.moves, 2, 'order does not matter: sorted by when it changed');
  assert.equal(m.first, '2026-12-10');
  assert.equal(m.last, '2027-02-28');
  // An epoch-millisecond date (HubSpot) reads as its day.
  assert.equal(closeDateMoves([{ close_date: String(Date.parse('2027-01-15T00:00:00Z')), changed_at: ago(5) }, { close_date: '2027-01-15', changed_at: ago(4) }]).moves, 0);
});

test('PIPE-08: open deals whose close date moved twice or more, over the open deals with a history', () => {
  const a = deal(), b = deal(), c = deal(), d = deal(), won = deal({ stage: 'closed_won' });
  const history = [
    ...moved(a.id, '2026-11-01', '2026-12-01', '2027-01-01'),          // 2 moves
    ...moved(b.id, '2026-11-01', '2026-12-01'),                         // 1 move
    ...moved(c.id, '2026-11-01', '2026-11-01'),                         // 0 moves
    ...moved(won.id, '2026-09-01', '2026-10-01', '2026-11-01'),         // closed: not eligible
  ];
  const r = byId(runChecks(snap([a, b, c, d, won], { close_date_history: history }), { now: NOW }))['PIPE-08'];
  assert.equal(r.status, 'ok');
  assert.equal(r.area, 'pipeline');
  assert.equal(r.eligible, 3, 'd has no history, so it is not judged');
  assert.equal(r.affected, 1);
  assert.deepEqual(r.samples.map(s => s.id), [a.id]);
  assert.match(r.finding, /^1 of 3 open deals had their close date moved twice or more/);
});

test('PIPE-08 says not assessed when the snapshot carries no close-date history', () => {
  for (const s of [snap([deal()]), snap([deal()], { close_date_history: [] })]) {
    const r = byId(runChecks(s, { now: NOW }))['PIPE-08'];
    assert.equal(r.status, 'not_assessed');
    assert.match(r.reason, /close-date history/);
  }
  const agent = byId(runChecks(snap([deal()], { source: 'agent_connector' }), { now: NOW }))['PIPE-08'];
  assert.match(agent.reason, /close_date_history/, 'tells the agent what to send');
});

test('PIPE-09: the latest timing a buyer stated, later than the CRM close date, is the finding', () => {
  const a = deal({ close_date: '2026-12-20T00:00:00Z' });
  const b = deal({ close_date: '2027-03-31T00:00:00Z' });
  const c = deal({ close_date: '2026-12-20T00:00:00Z' });
  const noDate = deal({ close_date: null });
  const timing = [
    { deal_id: a.id, starts_on: '2027-02-01', ends_on: '2027-03-31', said_at: ago(5), claim_id: 'c1' },     // later: finding
    { deal_id: b.id, starts_on: '2027-01-01', ends_on: '2027-03-31', said_at: ago(5), claim_id: 'c2' },     // within: fine
    { deal_id: c.id, starts_on: '2027-03-01', ends_on: '2027-03-01', said_at: ago(30), claim_id: 'c3' },    // older...
    { deal_id: c.id, starts_on: '2026-12-15', ends_on: '2026-12-15', said_at: ago(2), claim_id: 'c4' },     // ...the latest said wins
    { deal_id: noDate.id, starts_on: '2027-02-01', ends_on: '2027-02-01', said_at: ago(2), claim_id: 'c5' },
  ];
  const r = byId(runChecks(snap([a, b, c, noDate, deal()], { buyer_timing: timing }), { now: NOW }))['PIPE-09'];
  assert.equal(r.status, 'ok');
  assert.equal(r.area, 'pipeline');
  assert.equal(r.eligible, 3, 'open deals with a close date and a dated buyer timing');
  assert.equal(r.affected, 1);
  assert.deepEqual(r.samples.map(s => s.id), [a.id]);
  assert.deepEqual(r.extra.later[0], { deal_id: a.id, close_date: '2026-12-20', buyer_says: '2027-02-01', claim_id: 'c1' });
});

test('PIPE-09 is not assessed on an agent snapshot: it needs calls and email, said plainly', () => {
  const r = byId(runChecks(snap([deal()], { source: 'agent_connector' }), { now: NOW }))['PIPE-09'];
  assert.equal(r.status, 'not_assessed');
  assert.match(r.reason, /calls and in email/);
  const none = byId(runChecks(snap([deal()], { buyer_timing: [] }), { now: NOW }))['PIPE-09'];
  assert.equal(none.status, 'not_assessed');
  assert.match(none.reason, /No buyer/);
});

test('count mode cannot count PIPE-08 or PIPE-09, and says what would', () => {
  assert.match(NOT_COUNTABLE['PIPE-08'], /close_date_history/);
  assert.match(NOT_COUNTABLE['PIPE-09'], /calls and in email/);
  const res = byId(runCounts({ mode: 'counts', icp: { written: true }, checks: {} }, { now: NOW }));
  assert.equal(res['PIPE-08'].status, 'not_assessed');
  assert.equal(res['PIPE-09'].status, 'not_assessed');
});

test('the pipeline hygiene score is pinned on a fixture, weights included', () => {
  n = 0;
  // Ten open deals, every one touched recently and owned, in one new-business pipeline.
  const deals = Array.from({ length: 10 }, () => deal());
  deals[0].close_date = ago(5);              // PIPE-02: 1 of 10 past
  deals[1].amount = null;                    // PIPE-03: 1 of 10 missing amount
  const lost = [deal({ stage: 'closed_lost', close_date: ago(20), lost_reason: null }), deal({ stage: 'closed_lost', close_date: ago(30), lost_reason: 'Price' })]; // PIPE-04: 1 of 2
  const history = [...moved(deals[2].id, '2026-11-01', '2026-12-01', '2027-01-01'), ...moved(deals[3].id, '2026-11-01'), ...moved(deals[4].id, '2026-11-01'), ...moved(deals[5].id, '2026-11-01')]; // PIPE-08: 1 of 4
  const timing = [{ deal_id: deals[6].id, starts_on: day(ahead(90)), ends_on: day(ahead(90)), said_at: ago(3), claim_id: 'x' }, { deal_id: deals[7].id, starts_on: day(ahead(10)), ends_on: day(ahead(10)), said_at: ago(3), claim_id: 'y' }]; // PIPE-09: 1 of 2
  const res = runChecks(snap([...deals, ...lost], { close_date_history: history, buyer_timing: timing }), { now: NOW });
  const pipe = scorecard(res).find(a => a.area === 'pipeline');
  const status = Object.fromEntries(res.filter(r => r.area === 'pipeline').map(r => [r.id, r.status]));
  // PIPE-06 (no stage history) not assessed; PIPE-07 (no quiet deals) not applicable; the rest assessed.
  assert.deepEqual(status, { 'PIPE-01': 'ok', 'PIPE-02': 'ok', 'PIPE-03': 'ok', 'PIPE-04': 'ok', 'PIPE-06': 'not_assessed', 'PIPE-07': 'not_applicable', 'PIPE-08': 'ok', 'PIPE-09': 'ok' });
  assert.deepEqual(pipe.score_weights, { high: 3, medium: 2, low: 1 });
  // PIPE-01 high 1.0, PIPE-02 high 0.9, PIPE-03 medium 0.9, PIPE-04 medium 0.5, PIPE-08 medium 0.75, PIPE-09 medium 0.5
  // = (3 + 2.7 + 1.8 + 1 + 1.5 + 1) / (3 + 3 + 2 + 2 + 2 + 2) = 11 / 14 = 78.57 -> 79
  assert.equal(pipe.hygiene_score, 79);
  assert.deepEqual(pipe.checks, { assessed: 6, not_assessed: 1, not_applicable: 1 });
  assert.equal(RULES.find(r => r.id === 'PIPE-08').severity, 'medium');
  assert.equal(RULES.find(r => r.id === 'PIPE-09').severity, 'medium');
});

test('the warehouse snapshot carries the stored close-date history and dated buyer timing per open deal', () => {
  const s = buildSnapshot({
    now: NOW,
    dealRows: [
      { entity_id: 'deal1', name: 'Fernpoint expansion', stage: 'discovery', account_entity_id: 'co1', close_date: '2026-12-20' },
      { entity_id: 'deal2', name: 'Lumen pilot', stage: 'discovery', account_entity_id: 'co2', close_date: '2026-12-20' },
      { entity_id: 'deal3', name: 'Lumen rollout', stage: 'discovery', account_entity_id: 'co2', close_date: '2026-12-20' },
    ],
    closeDateRows: [
      { entity_id: 'deal1', value: '2026-11-01', observed_at: ago(40) },
      { entity_id: 'deal1', value: { value: '2026-12-20' }, observed_at: ago(10) },
    ],
    worksAt: [{ from_entity_id: 'p1', to_entity_id: 'co1' }],
    timingClaims: [
      // A person at co1, which has one open deal: that deal.
      { id: 'k1', entity_id: 'p1', valid_from: ago(4), supporting_observation_ids: [], value: { category: 'timeline', metadata: { fact_kind: 'event', occurred_start: '2027-02-01', occurred_end: '2027-02-28' } } },
      // co2 has two open deals: only the deal the source conversation was filed on.
      { id: 'k2', entity_id: 'co2', valid_from: ago(3), supporting_observation_ids: ['obs9'], value: { category: 'timeline', metadata: { fact_kind: 'event', occurred_start: '2027-01-10' } } },
      { id: 'k3', entity_id: 'co2', valid_from: ago(3), supporting_observation_ids: [], value: { category: 'timeline', metadata: { fact_kind: 'event', occurred_start: '2027-05-01' } } },
      // Not a dated timing: a state, another category, no date.
      { id: 'k4', entity_id: 'p1', valid_from: ago(2), value: { category: 'timeline', metadata: { fact_kind: 'state', occurred_start: '2027-09-01' } } },
      { id: 'k5', entity_id: 'p1', valid_from: ago(2), value: { category: 'budget', metadata: { fact_kind: 'event', occurred_start: '2027-09-01' } } },
      { id: 'k6', entity_id: 'p1', valid_from: ago(2), value: { category: 'timeline', metadata: { fact_kind: 'event' } } },
    ],
    observationDeals: [{ observation_id: 'obs9', deal_entity_id: 'deal3' }],
  });
  assert.deepEqual(s.close_date_history, [
    { deal_id: 'deal1', close_date: '2026-11-01', changed_at: ago(40) },
    { deal_id: 'deal1', close_date: '2026-12-20', changed_at: ago(10) },
  ]);
  assert.deepEqual(s.buyer_timing.map(t => [t.deal_id, t.starts_on, t.claim_id]).sort(), [['deal1', '2027-02-01', 'k1'], ['deal3', '2027-01-10', 'k2']]);
  const r = byId(runChecks(s, { now: NOW }));
  assert.equal(r['PIPE-08'].affected, 0, 'one move is not two');
  assert.equal(r['PIPE-09'].affected, 2);
});

test('records mode accepts close_date_history like stage_history, dates only', () => {
  const v = validateAgentSnapshot({
    deals: [{ id: 'h1', name: 'Harborline', stage: 'demo', is_closed: false, close_date: '2027-01-15' }],
    close_date_history: [
      { deal_id: 'h1', close_date: '2026-11-01', changed_at: '2026-10-01T00:00:00Z', note: 'dropped' },
      { deal_id: 'h1', close_date: '2026-12-01', changed_at: '2026-11-01T00:00:00Z' },
      { deal_id: 'h1', close_date: '2027-01-15', changed_at: '2026-11-20T00:00:00Z' },
    ],
  }, { now: NOW });
  assert.equal(v.ok, true, JSON.stringify(v.body));
  assert.deepEqual(v.stripped_fields.close_date_history, ['note']);
  assert.equal(v.snapshot.close_date_history.length, 3);
  assert.equal(v.snapshot.buyer_timing, undefined, 'an agent snapshot never carries buyer timing');
  assert.equal(byId(runChecks(v.snapshot, { now: NOW }))['PIPE-08'].affected, 1);
  const bad = validateAgentSnapshot({ deals: [{ id: 'h1' }], close_date_history: [{ deal_id: 'h1', close_date: '2026-11-01' }] }, { now: NOW });
  assert.equal(bad.ok, false);
  assert.ok(bad.body.errors.some(e => e.path === 'close_date_history[0].changed_at'));
});

test('PIPE-11: the interview asks where the forecast is built, the weekly review and defined forecast categories', () => {
  const ids = STANDING.map(q => q.id);
  for (const id of ['Q-FORECAST', 'Q-REVIEW', 'Q-CATEGORIES']) assert.ok(ids.includes(id), id);
  const { interview, audit } = interviewAudit(snap(Array.from({ length: 4 }, () => deal())), [], { now: NOW });
  assert.ok(interview.questions.some(q => q.id === 'Q-CATEGORIES') || interview.unknowns.some(u => u.question_id === 'Q-CATEGORIES'));
  assert.ok(audit.not_yet_checked.some(x => /defined forecast categories/.test(x)));
  assert.ok(!audit.not_yet_checked.some(x => /close dates moved/.test(x)), 'PIPE-08 checks it now');
});

test('a pipeline-area run lists the forecast questions, with any answer already given', async () => {
  const s = snap(Array.from({ length: 4 }, () => deal()));
  const store = { loadAnswers: async () => [{ question_id: 'Q-REVIEW', choice: 'weekly', round: 1, at: ago(1) }] };
  const audit = await runGtmAudit(null, 'ws', { now: NOW, area: 'pipeline', load: async () => s, store });
  const qs = audit.interview_questions;
  assert.deepEqual(qs.map(q => q.id), ['Q-FORECAST', 'Q-REVIEW', 'Q-CATEGORIES']);
  assert.equal(qs.find(q => q.id === 'Q-REVIEW').answered, 'weekly');
  assert.equal(qs.find(q => q.id === 'Q-FORECAST').answered, null);
  assert.ok(qs.every(q => q.ask && q.choices.length));
  assert.equal(auditSnapshot(s, { now: NOW, area: 'icp' }).interview_questions, undefined);
});

// ── found in the fresh review ──
test('PIPE-09 never hands a timing to the wrong deal, nor reads one said before the deal opened', () => {
  // A call filed on a closed deal at the company stays with that deal, even when the company has one open deal.
  const rows = buyerTimingRows({
    openDeals: [{ entity_id: 'open1', account_entity_id: 'co1' }],
    claims: [{ id: 'k1', entity_id: 'co1', valid_from: ago(3), supporting_observation_ids: ['obs1'], value: { category: 'timeline', metadata: { fact_kind: 'event', occurred_start: '2027-07-01' } } }],
    observationDeals: [{ observation_id: 'obs1', deal_entity_id: 'closed1' }],
  });
  assert.deepEqual(rows, []);

  const a = deal({ close_date: '2026-12-20T00:00:00Z', opened_at: ago(20) });
  const timing = [
    { deal_id: a.id, starts_on: '2027-06-01', said_at: ago(200), claim_id: 'old', filed: false },   // before the deal opened
    { deal_id: a.id, starts_on: '2026-12-15', said_at: ago(10), claim_id: 'filed', filed: true },   // filed on the deal
    { deal_id: a.id, starts_on: '2027-03-01', said_at: ago(2), claim_id: 'company', filed: false }, // newer, from the company only
  ];
  const r = byId(runChecks(snap([a], { buyer_timing: timing }), { now: NOW }))['PIPE-09'];
  assert.equal(r.affected, 0, 'the timing filed on the deal wins, and the one said before it opened is not read');
});

test('PIPE-09 allows a day of slack for a close date stored as an instant east or west of UTC', () => {
  const a = deal({ close_date: '2026-12-31T23:00:00Z' });   // 1 Jan in a portal east of UTC
  const b = deal({ close_date: '2026-12-20T00:00:00Z' });
  const timing = [
    { deal_id: a.id, starts_on: '2027-01-01', said_at: ago(2) },
    { deal_id: b.id, starts_on: '2026-12-22', said_at: ago(2) },
  ];
  const r = byId(runChecks(snap([a, b], { buyer_timing: timing }), { now: NOW }))['PIPE-09'];
  assert.deepEqual(r.samples.map(s => s.id), [b.id]);
});
