// Where the CRM and the evidence disagree (GET-1854): one entry per field, each with the source the
// truth lives in, named by type and date. Run: node --test packages/core/test/crmDiffers.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildCrmDiffers, crmDiffersLines, describeSource, periodOf, moneyIn, sourceType } from '../dist/services/crmDiffers.mjs';

const NOW = '2026-11-20T12:00:00.000Z';
const fact = (id, category, content, said_at, metadata = {}, extra = {}) => ({ id, category, content, said_at, metadata, ...extra });
const byField = (list, f) => list.find(e => e.field === f);

test('a competitor the buyer says covers it, plus a pushed date, reads as effectively lost, strongly', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd1', name: 'Fernpoint platform', stage: 'Proposal', status: 'open', amount: 40000, currency: 'USD', close_date: '2026-11-28' },
    facts: [
      fact('t1', 'timeline', 'Decision expected in November', '2026-09-10T10:00:00Z', { source_ref: 'source://fireflies/a1', source_title: 'Fernpoint discovery call', signal: { type: 'timeline', date: 'November 2026', what: 'decision' }, speaker: 'Ola Brandt' }),
      fact('c1', 'competitor', "Pathmint's onboarding module is included in what they already pay for", '2026-11-05T15:00:00Z',
        { source_ref: 'source://fireflies/a2', source_title: 'Fernpoint check-in', entity: 'Pathmint', quote: 'Pathmint already covers it in the plan we pay for', speaker: 'Ola Brandt' }),
      fact('t2', 'timeline', 'Will circle back in Q2', '2026-11-05T15:00:00Z', { source_ref: 'source://fireflies/a2', source_title: 'Fernpoint check-in', signal: { type: 'timeline', date: 'Q2', what: 'decision' }, speaker: 'Ola Brandt' }),
    ],
    competitorNames: ['Pathmint'],
    now: NOW,
  });
  const stage = byField(out, 'stage');
  assert.equal(stage.evidence_value, 'effectively lost to Pathmint');
  assert.equal(stage.strength, 'strong');
  assert.match(stage.crm_value, /^Proposal, closing 28 Nov 2026$/);
  assert.equal(stage.source.label, 'the check-in call on 5 Nov 2026');
  assert.equal(stage.source_ref, 'source://fireflies/a2');

  const close = byField(out, 'close_date');
  assert.equal(close.crm_value, '28 Nov 2026');
  assert.equal(close.evidence_value, 'Q2 2027');
  assert.equal(close.history.length, 2);
  assert.equal(close.set_by.value, 'Nov 2026');
  assert.equal(close.set_by.source, 'the discovery call on 10 Sep 2026');
  assert.equal(close.moved_by.source, 'the check-in call on 5 Nov 2026');
});

test('a Stripe cancel at period end plus a tool consolidation reads as probably not renewing', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd2', stage: 'Contract Sent', status: 'open', amount: 12000, close_date: '2026-12-15' },
    facts: [fact('r1', 'risk_signal', "Their VP is consolidating tools across the team", '2026-11-02T09:00:00Z', { source_ref: 'source://gmail/m9', source_title: 'Re: renewal' })],
    activities: [{ id: 'o1', activity_type: 'subscription_updated', occurred_at: '2026-11-10T08:00:00Z', source: 'stripe', summary: 'Subscription set to cancel_at_period_end', raw_data: { cancel_at_period_end: true } }],
    now: NOW,
  });
  const stage = byField(out, 'stage');
  assert.equal(stage.evidence_value, 'probably not renewing');
  assert.equal(stage.strength, 'strong');
  assert.equal(stage.source.type, 'billing');
  assert.equal(stage.also[0].kind, 'consolidation');
  assert.equal(stage.also[0].source, 'the renewal email on 2 Nov 2026');
});

test('a single hedged signal stays single strength', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd3', stage: 'Negotiation', status: 'open', close_date: '2026-12-01' },
    facts: [fact('x', 'general', 'They are not going to renew the subscription', '2026-11-12T09:00:00Z')],
    now: NOW,
  });
  assert.equal(byField(out, 'stage').strength, 'single');
});

test('a departed champion still on the CRM deal is a contact line, naming who speaks for them now', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd4', stage: 'Evaluation', status: 'open', roster: [{ id: 'p1', name: 'Rhea Lindqvist' }] },
    facts: [fact('a1', 'authority', 'Owns the budget for the rollout now', '2026-10-20T10:00:00Z', {}, { entity_id: 'p2' })],
    departed: [{ person_id: 'p1', left_at: '2026-10-01', source: { said_at: '2026-10-03T10:00:00Z', source_title: 'Harborline check-in', source_ref: 'source://fellow/c3' } }],
    people: [{ id: 'p1', name: 'Rhea Lindqvist' }, { id: 'p2', name: 'Tomas Weyl' }],
    now: NOW,
  });
  const c = byField(out, 'contact');
  assert.equal(c.crm_value, 'Rhea Lindqvist is still on the deal');
  assert.match(c.evidence_value, /^Rhea Lindqvist has left \(heard 1 Oct 2026\); Tomas Weyl now speaks for them$/);
  assert.equal(c.source.label, 'the check-in call on 3 Oct 2026');
});

test('a departure heard only as a fact is found by name', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd5', status: 'open', roster: [{ id: 'p1', name: 'Rhea Lindqvist' }] },
    facts: [fact('s1', 'staff_change', 'Rhea left Harborline last month', '2026-11-01T10:00:00Z', { change: 'left' }, { entity_id: 'p9' })],
    now: NOW,
  });
  assert.ok(byField(out, 'contact'));
  // "left a voicemail" is not a departure
  const none = buildCrmDiffers({
    deal: { id: 'd5', status: 'open', roster: [{ id: 'p1', name: 'Rhea Lindqvist' }] },
    facts: [fact('s2', 'general', 'Rhea left a voicemail about the invoice', '2026-11-01T10:00:00Z', {}, { entity_id: 'p1' })],
    now: NOW,
  });
  assert.equal(byField(none, 'contact'), undefined);
});

test('an order form amount that differs from the CRM amount names the attachment', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd6', status: 'open', amount: 28000, currency: 'USD' },
    facts: [fact('b1', 'budget', 'Order form shows $28,000 list, $23,800 after a 15% discount', '2026-08-28T14:00:00Z',
      { source_ref: 'source://gmail/att1', source_title: 'Harborline order form.pdf', doc_type: 'attachment' })],
    now: NOW,
  });
  const a = byField(out, 'amount');
  assert.equal(a.crm_value, '$28,000');
  assert.equal(a.evidence_value, '$23,800 after the discount');
  assert.equal(a.only_in, 'attachment');
  assert.equal(a.source.label, 'the order form attached on 28 Aug 2026');
});

test('a budget range is not the deal amount, and an equal figure is no difference', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd7', status: 'open', amount: 28000, currency: 'USD' },
    facts: [
      fact('b1', 'budget', 'Budget is about $50k this year', '2026-08-01T10:00:00Z'),
      fact('b2', 'budget', 'The signed quote is $28,000', '2026-08-20T10:00:00Z'),
    ],
    now: NOW,
  });
  assert.equal(byField(out, 'amount'), undefined);
});

test('a close date that matches what was said is no difference', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd8', status: 'open', close_date: '2027-03-20' },
    facts: [fact('t', 'timeline', 'Aiming to sign in March', '2026-11-01T10:00:00Z')],
    now: NOW,
  });
  assert.equal(byField(out, 'close_date'), undefined);
});

test('the rep dropdown against the reason the buyer gave', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd9', status: 'lost', crm_lost_reason: 'Price too high', stated_loss_reason: { key: 'competitor', competitor: 'Pathmint', source_ref: 'source://gong/z', said_at: '2026-10-02', title: 'Fernpoint renewal' } },
    now: NOW,
  });
  const l = byField(out, 'lost_reason');
  assert.equal(l.crm_value, 'Price too high');
  assert.equal(l.evidence_value, 'They chose a competitor (Pathmint)');
  assert.equal(l.source.label, 'the renewal call on 2 Oct 2026');
});

test('the CRM source against how they said they found us', () => {
  const out = buildCrmDiffers({
    deal: { id: 'd10', status: 'open', crm_source: 'PAID_SEARCH' },
    facts: [fact('d', 'discovery', 'Was introduced to us by a partner at Fernpoint', '2026-06-01T10:00:00Z')],
    now: NOW,
  });
  assert.equal(byField(out, 'source').evidence_value, 'referral');
});

test('a closed won deal with nothing contradicting has no lines, and the helpers behave', () => {
  assert.deepEqual(buildCrmDiffers({ deal: { id: 'd11', status: 'won', amount: 1000 } }), []);
  assert.deepEqual(buildCrmDiffers({}), []);
  assert.deepEqual(crmDiffersLines([]), []);
  assert.equal(periodOf('we may sign soon', '2026-11-01'), null);
  assert.equal(periodOf('Q1', '2026-11-01').label, 'Q1 2027');
  assert.equal(periodOf('by March', '2026-11-01').label, 'Mar 2027');
  assert.deepEqual(moneyIn('€12k and 3,500 USD'), [12000, 3500]);
  assert.equal(sourceType({ sourceRef: 'source://gmail/x' }), 'email');
  assert.equal(describeSource({ type: 'call', title: 'Pricing review', at: '2026-08-28T10:00:00Z' }).label, 'the pricing call on 28 Aug 2026');
  const lines = crmDiffersLines([{ field: 'stage', crm_value: 'Proposal', evidence_value: 'effectively lost to Pathmint', strength: 'strong', source: { label: 'the check-in call on 5 Nov 2026' } }]);
  assert.match(lines.join('\n'), /stage: CRM says Proposal; the evidence says effectively lost to Pathmint \[two signals agree: say it plainly\] \(the check-in call on 5 Nov 2026\)/);
});
