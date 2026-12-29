// A company's headcount from what a call or an email states (GET-1838). Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHeadcount, normaliseHeadcount, headcountOf, headcountObservation, headcountText } from '../src/engineV2/headcount.mjs';
import { checkItems } from '../src/engineV2/check.mjs';

test('the ways a company states its size become a number', () => {
  assert.equal(parseHeadcount("We're about 120 people"), 120);
  assert.equal(parseHeadcount('120 employees across two offices'), 120);
  assert.equal(parseHeadcount('Headcount of 85 after the merger'), 85);
  assert.equal(parseHeadcount('1,200 staff in Europe'), 1200);
  assert.equal(parseHeadcount('a hundred and twenty employees'), 120);
  assert.equal(parseHeadcount('Harborline is a 300 person company'), 300);
  assert.equal(parseHeadcount('A 40-person startup out of Lyon'), 40);
  assert.equal(parseHeadcount('a 40-person firm'), 40);
  assert.equal(parseHeadcount('A company of 300, mostly in Turin'), 300);
  assert.equal(parseHeadcount("They're a 60-person shop"), 60);
  assert.equal(parseHeadcount('They are roughly forty people'), 40);
  assert.equal(parseHeadcount('The company is about 75 people now'), 75);
  assert.equal(parseHeadcount('Fernpoint employs 200 people'), 200);
  assert.equal(parseHeadcount('employ about 200 people across Europe'), 200);
  assert.equal(parseHeadcount('200+ employees'), 200);
});

test('a range stays a range', () => {
  assert.deepEqual(parseHeadcount("we're between 100 and 150 people"), { min: 100, max: 150 });
  assert.deepEqual(parseHeadcount('100-150 employees'), { min: 100, max: 150 });
  assert.deepEqual(parseHeadcount('somewhere from 60 to 80 employees'), { min: 60, max: 80 });
});

test('people hired, let go, in one team, on a call, or seats are not the company\'s size', () => {
  assert.equal(parseHeadcount('Hiring 20 people this quarter'), null);
  assert.equal(parseHeadcount('Hiring 20 employees this quarter'), null);
  assert.equal(parseHeadcount('Laid off 30 people in March'), null);
  assert.equal(parseHeadcount('12 people in sales use HubSpot daily'), null);
  assert.equal(parseHeadcount('12 employees in sales'), null);
  assert.equal(parseHeadcount('Sales team of 12 reps'), null);
  assert.equal(parseHeadcount('8 people on the call'), null);
  assert.equal(parseHeadcount('Budget is about $55k'), null);
  assert.equal(parseHeadcount('Renewal on 2026-03-01 for 40 seats'), null);
  assert.equal(parseHeadcount(''), null);
});

// GET-1841: a bare number of people is never the company. These were filed as headcounts before.
test('a team, people doing something, or a bare count of people is not the company\'s size', () => {
  assert.equal(parseHeadcount('Champion going on parental leave; duties split between two people, no full cover'), null);
  assert.equal(parseHeadcount("Champion's responsibilities split between two people; no full cover"), null);
  assert.equal(parseHeadcount('CS team is Wren plus four CSMs (3.5 FTE); same CSM onboards and owns the account'), null);
  assert.equal(parseHeadcount('Scheduling calls is enormous; four people, ten emails, especially for big customers'), null);
  assert.equal(parseHeadcount('Has a CS team of 10 or more; onboarding projects longer than 30 days'), null);
  assert.equal(parseHeadcount('Admins train half their team; the other half never logs in, and renewal says only five people use it'), null);
  // A team, in any wording, was a headcount before (GET-1838); it no longer is.
  assert.equal(parseHeadcount('a team of 40'), null);
  assert.equal(parseHeadcount('A 40-person team, mostly remote'), null);
  assert.equal(parseHeadcount("We're a 40-person team"), null);
  assert.equal(parseHeadcount('Team headcount of 6'), null);
  // A bare number of people says nothing about who they are.
  assert.equal(parseHeadcount('Roughly forty people'), null);
  assert.equal(parseHeadcount('About 90 people in Lyon and Turin'), null);
  assert.equal(parseHeadcount('between 100 and 150 people'), null);
  assert.equal(parseHeadcount('3.5 FTE on support'), null);
  assert.equal(parseHeadcount('work split between 100 and 150 employees'), null);
  assert.equal(parseHeadcount('Has 40 staff in support'), null);
  assert.equal(parseHeadcount('only 5 employees use it'), null);
  assert.equal(parseHeadcount('400 users and 120 licences'), null);
  assert.equal(parseHeadcount('a company of 300 customers'), null);
  assert.equal(parseHeadcount("they're 4 people on the call"), null);
  assert.equal(parseHeadcount('we are 3 people involved in the rollout'), null);
});

test('the reader\'s own field is checked: a number, a range, or nothing', () => {
  assert.equal(normaliseHeadcount(120), 120);
  assert.equal(normaliseHeadcount('1,200'), 1200);
  assert.deepEqual(normaliseHeadcount({ min: 100, max: 150 }), { min: 100, max: 150 });
  assert.deepEqual(normaliseHeadcount({ min: 150, max: 100 }), { min: 100, max: 150 });
  assert.equal(normaliseHeadcount({ min: 90, max: 90 }), 90);
  assert.deepEqual(normaliseHeadcount('100-150'), { min: 100, max: 150 });
  assert.equal(normaliseHeadcount('lots'), null);
  assert.equal(normaliseHeadcount(0), null);
  assert.equal(normaliseHeadcount(-4), null);
  assert.equal(normaliseHeadcount([1, 2]), null);
});

test('only a learned fact about a company carries a headcount; the field wins over the words', () => {
  assert.equal(headcountOf({ kind: 'learned', about: 'c:Fernpoint', fact: 'About 120 employees in two offices' }), 120);
  assert.deepEqual(headcountOf({ kind: 'learned', about: 'c:Fernpoint', fact: 'Grew fast this year', headcount: { min: 100, max: 150 } }), { min: 100, max: 150 });
  assert.equal(headcountOf({ kind: 'learned', about: 'c:Fernpoint', fact: 'Runs on HubSpot', quote: "we're about 60 people, all on HubSpot" }), 60);
  // A buyer's question about a team size, or a person's fact, is not the company's size.
  assert.equal(headcountOf({ kind: 'question', about: 'c:Fernpoint', fact: 'Asked how long onboarding takes for a 40-person team' }), null);
  assert.equal(headcountOf({ kind: 'learned', about: 'p1', fact: 'Manages a team of 40' }), null);
  // A bare count in the fact gives nothing; the quote's "we're about 60 people" still does.
  assert.equal(headcountOf({ kind: 'learned', about: 'c:Fernpoint', fact: 'About 60 people, all on HubSpot', quote: "we're about 60 people" }), 60);
});

test('checkItems keeps a headcount only on a learned company fact', () => {
  const lines = [
    { id: 'L1', ref: 'p1', text: "We're about 120 people between Lyon and Turin." },
    { id: 'L2', ref: 'p1', text: 'I manage a team of twelve.' },
  ];
  const roster = [{ ref: 'p1', name: 'Mara Fenwick', side: 'them' }, { ref: 'u1', name: 'Theo Lind', side: 'us' }];
  const { kept } = checkItems([
    { id: 'i1', kind: 'learned', about: 'c:Fernpoint', fact: 'About 120 people in Lyon and Turin', quote: "We're about 120 people", lines: ['L1', 'L1'], headcount: 120 },
    { id: 'i2', kind: 'learned', about: 'p1', fact: 'Manages a team of 12', quote: 'I manage a team of twelve.', lines: ['L2', 'L2'], headcount: 12 },
    { id: 'i3', kind: 'learned', about: 'c:Fernpoint', fact: 'About 120 people', quote: "We're about 120 people", lines: ['L1', 'L1'], headcount: 'lots' },
  ], { lines, roster });
  assert.equal(kept.find(i => i.id === 'i1').headcount, 120);
  assert.equal('headcount' in kept.find(i => i.id === 'i2'), false);
  assert.equal('headcount' in kept.find(i => i.id === 'i3'), false);
});

test('the observation is keyed on the conversation and the company, with its quote', () => {
  const o = headcountObservation({ workspaceId: 'ws', entityId: 'co-1', value: 120, sourceRef: 'source://fellow/call-9', observedAt: '2026-11-02T10:00:00Z', quote: "We're about 120 people", fact: 'About 120 people', speaker: 'Mara Fenwick', lines: ['L1', 'L1'], claimId: 'cl-1' });
  assert.equal(o.kind, 'state');
  assert.equal(o.property, 'headcount');
  assert.equal(o.value, 120);
  assert.equal(o.source, 'conversation');
  assert.equal(o.sourceRef, 'source://fellow/call-9');
  assert.equal(o.externalId, 'headcount:source://fellow/call-9:co-1');
  assert.equal(o.raw.quote, "We're about 120 people");
});

test('a headcount reads as words', () => {
  assert.equal(headcountText(1200), '1,200 people');
  assert.equal(headcountText({ min: 100, max: 150 }), '100-150 people');
  assert.equal(headcountText(null), null);
});
