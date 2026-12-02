// A thumb on a lead a Play found (GET-1514).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leadFeedbackStats, leadDecisionId, LEAD_FEEDBACK } from '../dist/db/leadFeedback.mjs';

const row = (verdict, score, note = null) => ({ category: LEAD_FEEDBACK, verdict, icp_score_at_decision: score, verdict_note: note });

test('one verdict per Play per lead, so a second thumb changes the first', () => {
  assert.equal(leadDecisionId('play1', 'e1'), 'lead:play1:e1');
  assert.equal(leadDecisionId('play1', 'e1'), leadDecisionId('play1', 'e1'));
  // A different Play rules separately; an ad-hoc thumb still has a home.
  assert.notEqual(leadDecisionId('play2', 'e1'), leadDecisionId('play1', 'e1'));
  assert.equal(leadDecisionId(null, 'e1'), 'lead:adhoc:e1');
});

test('precision and the score on each side of the thumb', () => {
  const s = leadFeedbackStats([row('accepted', 90), row('accepted', 80), row('rejected', 72)]);
  assert.equal(s.kept, 2);
  assert.equal(s.dropped, 1);
  assert.equal(s.precision, 2 / 3);
  assert.equal(s.mean_score_kept, 85);
  assert.equal(s.mean_score_dropped, 72);
});

test('a scored no is kept, because that is how a wrong threshold is found', () => {
  // Every dropped lead scored ABOVE the 70 cut-off, so the cut-off is not the problem - the
  // model is. A loop that threw the scores away could never see this.
  const s = leadFeedbackStats([row('rejected', 88, 'healthcare'), row('rejected', 91, 'too big'), row('accepted', 75)]);
  assert.ok(s.mean_score_dropped > s.mean_score_kept);
  assert.deepEqual(s.reasons, ['healthcare', 'too big']);
});

test('three thumbs-down is not a pattern', () => {
  // The floor is the whole safeguard: below it, nothing may be proposed to the Brain.
  assert.equal(leadFeedbackStats([row('rejected', 60), row('rejected', 62), row('rejected', 65)]).enough, false);
  assert.equal(leadFeedbackStats(Array.from({ length: 10 }, () => row('rejected', 60))).enough, true);
  // And a caller may demand more than the default before it writes anything.
  assert.equal(leadFeedbackStats(Array.from({ length: 10 }, () => row('rejected', 60)), { floor: 25 }).enough, false);
});

test('only lead verdicts count; deal attribution in the same table is ignored', () => {
  const mixed = [row('accepted', 80), { category: 'deal_attribution', verdict: 'rejected' }, { category: null, verdict: 'accepted' }];
  const s = leadFeedbackStats(mixed);
  assert.equal(s.total, 1);
  assert.equal(s.kept, 1);
});

test('no feedback yet is not a precision of zero', () => {
  const s = leadFeedbackStats([]);
  assert.equal(s.total, 0);
  assert.equal(s.precision, null, 'null, not 0 - nobody has judged anything');
  assert.equal(s.mean_score_kept, null);
  assert.equal(s.enough, false);
});
