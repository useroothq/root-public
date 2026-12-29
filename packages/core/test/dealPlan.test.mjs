// GET-1852: a quiet deal with a dated plan is paused on purpose, and two deals at one account keep
// their own activity. The rules (services/dealPlan.mjs) and the reads (db/dealPlans.mjs).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { datedStepFromText, planCandidates, dealPlan, dealActivity } from '../src/services/dealPlan.mjs';
import { loadDealScopes, scopedDealActivity, loadDealPlans } from '../src/db/dealPlans.mjs';
import { quietDeals, METRICS, describeMetric } from '../src/metrics/index.mjs';
import { memDb } from './helpers/memDb.mjs';

const NOW = Date.parse('2026-12-08T12:00:00Z');
const ago = (d) => new Date(NOW - d * 86_400_000).toISOString();
const ahead = (d) => new Date(NOW + d * 86_400_000).toISOString();

test('a rep note with a pause and a booked call: the booked day is the plan', () => {
  const step = datedStepFromText('Budget frozen until their new fiscal year. Ana asked to reconnect in April; call booked for 3 April.', '2026-09-23T10:00:00Z');
  assert.deepEqual(step, { text: 'Ana asked to reconnect in April; call booked for 3 April.', date: '2027-04-03' });
});

test('dates: day-month, month-day, ISO, a month alone, and the year rolled only when the date is well past', () => {
  assert.equal(datedStepFromText('Demo scheduled for March 4th.', '2026-11-01').date, '2027-03-04');
  assert.equal(datedStepFromText('Kickoff on 2027-02-10 agreed.', '2026-11-01').date, '2027-02-10');
  assert.equal(datedStepFromText('Follow up in January.', '2026-12-08').date, '2027-01-01');
  assert.equal(datedStepFromText('Review call on 15 December 2026.', '2026-11-01').date, '2026-12-15');
  assert.equal(datedStepFromText('Met on 3 September, good call.', '2026-09-23'), null, 'a recent past date is the past');
  assert.equal(datedStepFromText('They may sign soon.', '2026-09-23'), null, '"may" is not a month');
  assert.equal(datedStepFromText('Budget frozen until April.', '2026-09-23'), null, 'a date with no step agreed is not a plan');
  assert.equal(datedStepFromText('Call on 3 April cancelled.', '2026-09-23'), null, 'a cancelled step is not a plan');
  assert.equal(datedStepFromText('', '2026-09-23'), null);
  assert.equal(datedStepFromText('Call booked for 3 April.', null), null, 'no date written, nothing to read it against');
});

test('the plan is the soonest candidate dated today or later, with where it came from', () => {
  const candidates = planCandidates({
    meetings: [{ at: ago(3), title: 'Old sync' }, { at: ahead(40), title: 'Pricing review', source_ref: 'cal:1' }],
    steps: [
      { title: 'Send the security pack', due_at: ahead(10), status: 'open', source_ref: 'call:9' },
      { title: 'Done already', due_at: ahead(2), status: 'done' },
      { title: 'Overdue', due_at: ago(5), status: 'open' },
    ],
    notes: [{ text: 'Call booked for 3 April.', at: '2026-09-23', source_ref: 'note:1' }],
  });
  assert.deepEqual(dealPlan(candidates, NOW), {
    text: 'Send the security pack', date: new Date(NOW + 10 * 86_400_000).toISOString().slice(0, 10),
    source: 'step', source_ref: 'call:9', agreed_at: null,
  });
  const noteOnly = dealPlan(planCandidates({ notes: [{ text: 'Call booked for 3 April.', at: '2026-09-23', source_ref: 'note:1' }] }), NOW);
  assert.equal(noteOnly.date, '2027-04-03');
  assert.equal(noteOnly.source, 'note');
  assert.equal(dealPlan(planCandidates({ meetings: [{ at: ago(1) }] }), NOW), null, 'only the past: no plan');
  assert.equal(dealPlan([], NOW), null);
});

test('one open deal at an account: the account\'s activity is the deal\'s when it is newer', () => {
  assert.deepEqual(dealActivity({ own: ago(60), accountAt: ago(2) }), { at: ago(2), basis: 'account' });
  assert.deepEqual(dealActivity({ own: ago(2), accountAt: ago(60) }), { at: ago(2), basis: 'deal' });
  assert.deepEqual(dealActivity({ stakeholders: [{ id: 'p1', at: ago(4) }], accountAt: ago(4) }), { at: ago(4), basis: 'deal' });
  assert.deepEqual(dealActivity({}), { at: null, basis: null });
});

test('two open deals, two buying teams: each deal keeps its own people\'s activity', () => {
  const accountPeople = [{ id: 'ops1', at: ago(70) }, { id: 'cs1', at: ago(3) }, { id: 'new1', at: ago(30) }];
  // The ops deal: its own team went quiet 70 days ago; the CS team's emails are not its activity.
  const ops = dealActivity({ stakeholders: [{ id: 'ops1', at: ago(70) }], accountAt: ago(3), accountPeople, otherDealPeople: ['cs1'] });
  assert.deepEqual(ops, { at: ago(30), basis: 'account' }, 'someone on neither deal still counts for both');
  // The CS deal: nothing filed on it, but its people wrote three days ago.
  const cs = dealActivity({ own: ago(90), stakeholders: [{ id: 'cs1', at: ago(3) }], accountAt: ago(3), accountPeople, otherDealPeople: ['ops1'] });
  assert.deepEqual(cs, { at: ago(3), basis: 'deal' });
  // A deal with no people of its own at a shared account: only the people on no other deal.
  const bare = dealActivity({ accountAt: ago(3), accountPeople, otherDealPeople: ['ops1', 'cs1'] });
  assert.deepEqual(bare, { at: ago(30), basis: 'account' });
  // A rep's note on the company itself, with nobody on it, is no one deal's: it counts for both.
  const noted = dealActivity({ stakeholders: [{ id: 'ops1', at: ago(70) }], accountAt: ago(3), accountPeople, otherDealPeople: ['cs1'], accountOwnAt: ago(10) });
  assert.deepEqual(noted, { at: ago(10), basis: 'account' });
  const quietTeam = dealActivity({ stakeholders: [{ id: 'ops1', at: ago(70) }], accountPeople: [{ id: 'cs1', at: ago(3) }], otherDealPeople: ['cs1'], accountOwnAt: ago(40) });
  assert.deepEqual(quietTeam, { at: ago(40), basis: 'account' }, 'without the note this deal would read 70 days quiet');
});

test('the quiet measure counts the quiet deals with no plan', () => {
  const r = quietDeals([
    { last_activity_at: ago(80), plan: { date: '2027-04-03' } },
    { last_activity_at: ago(80), plan: null },
    { last_activity_at: ago(2) },
  ], { quiet_after_days: 45 }, NOW);
  assert.deepEqual([r.count, r.without_plan, r.of], [2, 1, 3]);
  assert.equal(METRICS.plan.kind, 'field');
  assert.match(describeMetric('plan'), /dated today or later/);
  assert.match(describeMetric('quiet_deals', { quiet_after_days: 45 }), /several open deals/);
});

// ── The reads, against an in-memory database ──

function world() {
  const WS = 'ws1';
  return {
    WS,
    db: memDb({
      relationships: [
        { workspace_id: WS, type: 'stakeholder_of', from_entity_id: 'p-ops', to_entity_id: 'deal-ops', valid_to: null },
        { workspace_id: WS, type: 'stakeholder_of', from_entity_id: 'p-cs', to_entity_id: 'deal-cs', valid_to: null },
        { workspace_id: WS, type: 'stakeholder_of', from_entity_id: 'p-fern', to_entity_id: 'deal-fern', valid_to: null },
      ],
      entity_list_rows: [
        { workspace_id: WS, kind: 'account', entity_id: 'acc-harbor', last_activity_at: ago(3) },
        { workspace_id: WS, kind: 'account', entity_id: 'acc-fern', last_activity_at: ago(80) },
        { workspace_id: WS, kind: 'person', entity_id: 'p-ops', company_id: 'acc-harbor', last_activity_at: ago(70) },
        { workspace_id: WS, kind: 'person', entity_id: 'p-cs', company_id: 'acc-harbor', last_activity_at: ago(3) },
        { workspace_id: WS, kind: 'person', entity_id: 'p-fern', company_id: 'acc-fern', last_activity_at: ago(80) },
      ],
      observation_deals: [
        { workspace_id: WS, observation_id: 'o-note', deal_entity_id: 'deal-fern' },
        { workspace_id: WS, observation_id: 'o-old', deal_entity_id: 'deal-cs' },
      ],
      observations: [
        { id: 'o-note', workspace_id: WS, entity_id: 'p-fern', property: 'interaction.note_added', observed_at: '2026-09-23T10:00:00Z',
          value: { description: 'Note', summary: 'Budget frozen until their new fiscal year. Reconnect in April; call booked for 3 April.' }, source_ref: 'hubspot:note:1' },
        { id: 'o-old', workspace_id: WS, entity_id: 'p-cs', property: 'interaction.email_sent', observed_at: ago(90), value: {} },
        { id: 'o-meet', workspace_id: WS, entity_id: 'p-ops', property: 'interaction.meeting_scheduled', observed_at: ahead(5), value: { description: 'Ops review' } },
      ],
      claims: [],
    }),
    deals: [
      { id: 'deal-ops', company_id: 'acc-harbor', status: 'open', last_activity_at: ago(70) },
      { id: 'deal-cs', company_id: 'acc-harbor', status: 'open', last_activity_at: ago(90) },
      { id: 'deal-fern', company_id: 'acc-fern', status: 'open', last_activity_at: '2026-09-23T10:00:00Z' },
      { id: 'deal-won', company_id: 'acc-fern', status: 'won', last_activity_at: null },
    ],
  };
}

test('reads: each deal at a shared account gets its own team\'s activity', async () => {
  const { db, WS, deals } = world();
  const scopes = await loadDealScopes(db, WS, deals);
  assert.equal(scopes.has('deal-won'), false, 'closed deals keep the old rule');
  assert.deepEqual(scopedDealActivity(deals[1], scopes.get('deal-cs')), { at: ago(3), basis: 'deal' });
  assert.deepEqual(scopedDealActivity(deals[0], scopes.get('deal-ops')), { at: ago(70), basis: 'deal' });
});

test('reads: a dated note on the deal and a booked meeting are plans; a deal with neither has none', async () => {
  const { db, WS, deals } = world();
  const scopes = await loadDealScopes(db, WS, deals);
  const plans = await loadDealPlans(db, WS, deals, scopes, { now: NOW });
  assert.deepEqual(plans.get('deal-fern'), {
    text: 'Reconnect in April; call booked for 3 April.', date: '2027-04-03', source: 'note',
    source_ref: 'hubspot:note:1', agreed_at: '2026-09-23T10:00:00Z',
  });
  assert.equal(plans.get('deal-ops').source, 'meeting');
  assert.equal(plans.get('deal-ops').text, 'Ops review');
  assert.equal(plans.get('deal-cs'), null, 'the other team\'s meeting is not this deal\'s plan');
  assert.equal(plans.has('deal-won'), false);
});
