// Closing this month, judged from the evidence (GET-1853). The CRM close date is an input, never the filter:
// a deal waiting only on a signature with a January close date is likely in December, and a December deal
// whose buyer just pushed it is not.
//
// Run: node --test packages/core/test/likelyThisMonth.test.mjs (after tsc: the module is read from dist)

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeLikelyThisMonth, waitingStepsIn, waitingPhrase, monthOf, LIKELY_THIS_MONTH_DEFINITION, WAITING_ON_DEFINITION } from '../dist/services/likelyThisMonth.mjs';
import { METRICS, metricCatalog } from '../dist/metrics/index.mjs';

const NOW = Date.parse('2026-12-04T12:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();

const deal = (over = {}) => ({
  stage: 'negotiation', stage_label: 'Contract Sent', close_date: '2026-12-19T00:00:00Z', forecast_category: null,
  next_step: null, next_step_at: null, last_activity_at: daysAgo(3), opened_at: '2026-08-01T00:00:00Z',
  slip: { moves: 0, slipping_without_progress: false, last_push: null }, buyer_timing: null, ...over,
});
const fact = (text, over = {}) => ({ id: `f-${text.length}`, category: 'timeline', text, said_at: daysAgo(4), source_ref: 'source://fireflies/harborline-call-1', side: 'them', ...over });

test('waiting on: the steps in the order said, with the person who signs', () => {
  assert.equal(waitingPhrase(waitingStepsIn("Only the CEO's countersignature is left before it is done.")), 'CEO countersignature');
  assert.equal(waitingPhrase(waitingStepsIn('Countersignature from their CEO is the last step.')), 'CEO countersignature');
  assert.equal(waitingPhrase(waitingStepsIn('Legal redlines come back Friday, then the CFO signs.')), 'legal redlines, then CFO signature');
  assert.equal(waitingPhrase(waitingStepsIn('Waiting on procurement paperwork to issue the vendor number.')), 'procurement paperwork');
  assert.equal(waitingPhrase(waitingStepsIn('Security review is still open with their infosec team.')), 'security review');
  assert.deepEqual(waitingStepsIn('Procurement countersigned the order form this week.').map((s) => s.key), ['signed'], 'signed with nothing pending is done');
  assert.deepEqual(waitingStepsIn('They want to sign up twenty more users next year.'), [], 'sign up is not a signature');
  assert.deepEqual(waitingStepsIn('They liked the demo of the Lumen dashboard.'), []);
});

test('a deal waiting only on a countersignature is likely this month even with a CRM close date next month', () => {
  const r = judgeLikelyThisMonth(
    deal({ close_date: '2027-01-09T00:00:00Z', forecast_category: 'COMMIT' }),
    [fact("Only the CEO's countersignature is left; the renewal is otherwise agreed.", { quote: 'All that is left is our CEO countersigning.' })],
    { now: NOW },
  );
  assert.equal(r.verdict, 'likely');
  assert.equal(r.waiting_on.text, 'CEO countersignature');
  assert.equal(r.waiting_on.kind, 'paper');
  assert.equal(r.waiting_on.source_ref, 'source://fireflies/harborline-call-1');
  assert.equal(r.crm.close_date_is, 'later');
  assert.equal(r.crm_disagrees, true);
  assert.match(r.disagreement, /2027-01-09 is after 2026-12/);
});

test('legal redlines then a signature, due this month: likely, and the CRM agrees', () => {
  const r = judgeLikelyThisMonth(deal(), [fact('Legal redlines are with their counsel, then the CFO signs.', { category: 'buying_signal' })], { now: NOW });
  assert.equal(r.verdict, 'likely');
  assert.equal(r.waiting_on.text, 'legal redlines, then CFO signature');
  assert.equal(r.crm_disagrees, false);
});

test('procurement paperwork on a deal due this month is likely, not merely possible', () => {
  const r = judgeLikelyThisMonth(deal({ stage: 'demo', stage_label: 'Proposal', close_date: '2026-12-22' }),
    [fact('Fernpoint is waiting on procurement paperwork before the PO can be cut.', { category: 'blocker' })], { now: NOW });
  assert.equal(r.verdict, 'likely');
  assert.equal(r.waiting_on.text, 'procurement paperwork, then purchase order');
});

test('a stall said recently holds a deal the CRM says closes this month, and says so', () => {
  const r = judgeLikelyThisMonth(deal(),
    [fact('Contract is with legal for review.', { said_at: daysAgo(20) }),
      fact('Budget approval moved to next quarter after the reorg.', { category: 'risk_signal', said_at: daysAgo(6) })], { now: NOW });
  assert.equal(r.verdict, 'not_this_month');
  assert.match(r.against[0].reason, /^stalling/);
  assert.equal(r.against[0].source_ref, 'source://fireflies/harborline-call-1');
  assert.equal(r.crm_disagrees, true);
  assert.match(r.disagreement, /is in 2026-12, but stalling/);
});

test('an onboarding plan after signing is not a stall', () => {
  const r = judgeLikelyThisMonth(deal(), [fact('The CFO signs this week; kickoff is next quarter.', { category: 'timeline' })], { now: NOW });
  assert.equal(r.verdict, 'likely');
});

test('a departed champion or a slipping close date holds the deal', () => {
  const left = judgeLikelyThisMonth(deal(), [
    fact('Signature expected from the COO next week.'),
    fact('Dana Reyes, our champion at Harborline, has left the company.', { category: 'staff_change', person_id: 'p1', said_at: daysAgo(2) }),
  ], { now: NOW });
  assert.equal(left.verdict, 'not_this_month');
  assert.match(left.against[0].reason, /left/);

  const byRole = judgeLikelyThisMonth(deal(), [
    fact('Signature expected next week.'),
    fact('Sam Okafor resigned last Friday.', { category: 'staff_change', person_id: 'p2', said_at: daysAgo(2) }),
  ], { now: NOW, roles: new Map([['p2', 'economic_buyer']]) });
  assert.equal(byRole.verdict, 'not_this_month');

  const slipping = judgeLikelyThisMonth(deal({ slip: { moves: 3, slipping_without_progress: true, last_push: null } }),
    [fact('Signature expected next week.')], { now: NOW });
  assert.equal(slipping.verdict, 'not_this_month');
  assert.match(slipping.against[0].reason, /moved 3 times/);
});

test('a recent push past the month holds, unless a newer fact says only paper is left', () => {
  const push = { moves: 1, slipping_without_progress: false, last_push: { from: '2026-12-15', to: '2027-01-15', at: daysAgo(10) } };
  const held = judgeLikelyThisMonth(deal({ close_date: '2027-01-15', slip: push }), [fact('Waiting on the order form signature.', { said_at: daysAgo(15) })], { now: NOW });
  assert.equal(held.verdict, 'not_this_month');
  assert.match(held.against[0].reason, /pushed from 2026-12-15 to 2027-01-15/);

  const newer = judgeLikelyThisMonth(deal({ close_date: '2027-01-15', slip: push }), [fact('Waiting on the order form signature.', { said_at: daysAgo(3) })], { now: NOW });
  assert.equal(newer.verdict, 'likely');
  assert.equal(newer.crm_disagrees, true);
});

test('the buyer naming a later date holds the deal', () => {
  const r = judgeLikelyThisMonth(deal({ buyer_timing: { starts_on: '2027-02-01', said_at: daysAgo(5), source_ref: 'source://gmail/t1' } }), [], { now: NOW });
  assert.equal(r.verdict, 'not_this_month');
  assert.match(r.against[0].reason, /later date: 2027-02-01/);
});

test('late and due with no step on paper is possible; waiting_on falls back to the CRM next step', () => {
  const r = judgeLikelyThisMonth(deal({ next_step: 'Send revised pricing to Harborline', next_step_at: daysAgo(2) }), [], { now: NOW });
  assert.equal(r.verdict, 'possible');
  assert.equal(r.waiting_on.kind, 'crm_next_step');
  assert.equal(r.waiting_on.source_ref, 'crm:next_step');
  assert.equal(r.waiting_on.text, 'Send revised pricing to Harborline');

  const none = judgeLikelyThisMonth(deal({ stage: 'discovery', stage_label: 'Discovery', close_date: '2027-03-01' }), [], { now: NOW });
  assert.equal(none.verdict, 'not_this_month');
  assert.equal(none.waiting_on.text, 'nothing on record');
  assert.equal(none.crm_disagrees, false);
});

test('a step on paper said long ago is not what the deal waits on now', () => {
  const r = judgeLikelyThisMonth(deal(), [fact('Waiting on procurement paperwork.', { said_at: daysAgo(90) })], { now: NOW });
  assert.equal(r.verdict, 'possible');
  assert.equal(r.waiting_on.fresh, false);
});

test('a quiet deal with nothing said lately is not this month', () => {
  const r = judgeLikelyThisMonth(deal({ last_activity_at: daysAgo(40) }), [fact('Waiting on signature.', { said_at: daysAgo(40) })], { now: NOW });
  assert.equal(r.verdict, 'not_this_month');
  assert.match(r.against[0].reason, /^quiet/);
});

test('the month is the calendar month of now, in UTC', () => {
  assert.deepEqual(monthOf(NOW), { month: '2026-12', starts: '2026-12-01', ends: '2026-12-31' });
});

test('technical or non-contract uses of "signed" do not read as a signed contract', () => {
  assert.deepEqual(waitingStepsIn('Encrypted at rest, and file links are signed and expire.'), []);
  assert.deepEqual(waitingStepsIn('Downloads use pre-signed URLs with a 15-minute TTL.'), []);
  assert.ok(!waitingStepsIn('Security signed off on the questionnaire last week.').some((s) => s.key === 'signed'));
  assert.deepEqual(waitingStepsIn('They signed the order form yesterday.').map((s) => s.key), ['signed']);
});

test('negotiating or pushing back on contract clauses is not a timeline stall', () => {
  const r = judgeLikelyThisMonth(
    deal({ stage: 'negotiation', stage_label: 'Contract Sent', close_date: '2026-12-18', forecast_category: 'COMMIT' }),
    [fact('Legal sent DPA redlines; liability cap and audit rights remain disputed.', {
      category: 'objection',
      quote: 'We accepted most of them. Two we pushed back on, the liability cap and the audit rights.',
      said_at: daysAgo(5),
    })],
    { now: NOW },
  );
  assert.equal(r.verdict, 'likely');
  assert.equal(r.against.length, 0);
});

test('the registry carries the definitions, served by the outlook', () => {
  assert.equal(METRICS.likely_this_month.kind, 'field');
  assert.equal(METRICS.likely_this_month.definition(), LIKELY_THIS_MONTH_DEFINITION());
  assert.equal(METRICS.waiting_on.definition(), WAITING_ON_DEFINITION());
  const cat = metricCatalog();
  assert.ok(cat.find((m) => m.key === 'likely_this_month' && /outlook/.test(m.served_by)));
});

test('a renewal under review is not likely this month, even with the paperwork in hand and the rep calling it commit', () => {
  const r = judgeLikelyThisMonth(
    deal({ close_date: '2026-12-31T00:00:00Z', forecast_category: 'COMMIT' }),
    [
      fact('Has the renewal paperwork but has not acted on it yet', { category: 'buying_signal', said_at: daysAgo(29) }),
      fact('Their COO is consolidating tools this year; everything is under review', { category: 'risk_signal', said_at: daysAgo(29) }),
    ],
    { now: NOW },
  );
  assert.equal(r.verdict, 'not_this_month');
  assert.ok(r.against.some((a) => /consolidating/.test(a.reason)));
  for (const t of ['We plan to cancel at the end of the term', 'They are not going to renew', 'Looking at alternatives before the renewal']) {
    assert.equal(judgeLikelyThisMonth(deal({ forecast_category: 'COMMIT' }), [fact('The order form is with procurement'), fact(t, { category: 'risk_signal' })], { now: NOW }).verdict, 'not_this_month', t);
  }
  assert.equal(judgeLikelyThisMonth(deal({ forecast_category: 'COMMIT' }), [fact('Waiting on procurement paperwork to issue the vendor number.')], { now: NOW }).verdict, 'likely', 'a plain paperwork wait is still likely');
});
