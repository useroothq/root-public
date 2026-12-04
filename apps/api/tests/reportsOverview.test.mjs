// The Reports page's business read: pipeline by stage, the sales team, retention. Pure: no DB.
//
// The invariants that matter: the stage bars are the primary pipeline's, in its own order, and add
// up to the deals behind them; a rep's at-risk count is Home's rule; a task or a follow-up lands on
// the rep who owes it, never on a guess; a rep reads only their own row; and a number we could not
// read (or that the CRM does not record) is null, never a reassuring 0.
//
// Run: cd apps/api && node --test tests/reportsOverview.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  inPrimaryPipeline, pipelineByStage, isOverdue, overdueOwnTasks, buildRepRows, retentionOf, parseSections,
} from '../src/routes/api/reportsOverview.mjs';

const NOW = Date.parse('2026-10-02T15:00:00Z');
const daysAgo = (n) => new Date(NOW - n * 86_400_000).toISOString();
const day = (n) => new Date(NOW + n * 86_400_000).toISOString().slice(0, 10);

const LADDER = [
  { key: 'intake_scoping', label: 'Intake / Scoping', external_ref: 'appointmentscheduled', sort_order: 0, kind: 'active' },
  { key: 'demo_booked', label: 'Demo Booked', external_ref: 'qualifiedtobuy', sort_order: 1, kind: 'active' },
  { key: 'demo_held', label: 'Demo Held', external_ref: 'presentationscheduled', sort_order: 2, kind: 'active' },
  { key: 'quote_issued_draft', label: 'Quote Issued (Draft)', external_ref: 'contractsent', sort_order: 3, kind: 'active' },
  { key: 'closed_won', label: 'Closed Won', external_ref: 'closedwon', sort_order: 4, kind: 'won' },
  { key: 'closed_lost', label: 'Closed Lost', external_ref: 'closedlost', sort_order: 5, kind: 'lost' },
];

const deal = (id, over = {}) => ({
  id, name: `Deal ${id}`, stage: 'Demo Booked', status: 'open', value: 1000, owner_name: 'Lucan Ferrow',
  pipeline_id: 'default', pipeline: ' Sales Pipeline', last_activity_at: daysAgo(1), health_score: null, ...over,
});

test('a deal is in the primary pipeline when it matches, or when its pipeline is unknown', () => {
  assert.equal(inPrimaryPipeline({ pipeline_id: 'default' }, 'default'), true);
  assert.equal(inPrimaryPipeline({ pipeline_id: ' default ' }, 'default'), true);
  assert.equal(inPrimaryPipeline({ pipeline_id: '555000111' }, 'default'), false);
  assert.equal(inPrimaryPipeline({ pipeline_id: null }, 'default'), true);
  // No recorded primary: every deal, exactly as before pipelines had an identity.
  assert.equal(inPrimaryPipeline({ pipeline_id: '555000111' }, null), true);
});

test('stages come in the ladder order, matched through stray whitespace, with empty rungs kept', () => {
  const p = pipelineByStage([
    deal('a', { stage: ' Intake / Scoping', value: '100.4' }),
    deal('b', { stage: 'Quote Issued (Draft) ', value: 5000 }),
    deal('c', { stage: 'Quote Issued (Draft)', value: null }),
    deal('d', { stage: 'qualifiedtobuy', value: 250 }),        // the CRM's stage id, not its label
  ], LADDER, 'default');
  assert.deepEqual(p.stages, [
    { stage: 'Intake / Scoping', count: 1, value: 100 },
    { stage: 'Demo Booked', count: 1, value: 250 },
    { stage: 'Demo Held', count: 0, value: 0 },
    { stage: 'Quote Issued (Draft)', count: 2, value: 5000 },
  ]);
  assert.equal(p.pipeline_ref, 'default');
  assert.equal(p.name, 'Sales Pipeline');
  assert.equal(p.total_count, 4);
  assert.equal(p.total_value, 5350);
});

test("another pipeline's deals stay out of the bars; a stage the ladder does not know stays in", () => {
  const p = pipelineByStage([
    deal('a'),
    deal('b', { pipeline_id: '555000111', stage: 'Prospecting/Lead', value: 9999 }),
    deal('c', { stage: 'Pending Legal', value: 700 }),
    deal('d', { stage: 'Pending Legal', value: 300 }),
    deal('e', { stage: null, value: 50 }),
    deal('f', { pipeline_id: null, stage: 'Demo Held', value: 10 }),
  ], LADDER, 'default');
  assert.equal(p.total_count, 5);
  assert.ok(!p.stages.some((s) => s.stage === 'Prospecting/Lead'));
  // Ladder first, then the unknown stage by name, then the stageless deals last.
  assert.deepEqual(p.stages.map((s) => s.stage), ['Intake / Scoping', 'Demo Booked', 'Demo Held', 'Quote Issued (Draft)', 'Pending Legal', null]);
  assert.equal(p.stages.reduce((n, s) => n + s.count, 0), p.total_count);
  // Closed rungs are not part of an open funnel.
  assert.ok(!p.stages.some((s) => s.stage === 'Closed Won' || s.stage === 'Closed Lost'));
});

test('no ladder at all still lists every open deal, biggest stage first', () => {
  const p = pipelineByStage([deal('a', { stage: 'B' }), deal('b', { stage: 'A' }), deal('c', { stage: 'A' })], [], null);
  assert.deepEqual(p.stages.map((s) => [s.stage, s.count]), [['A', 2], ['B', 1]]);
  assert.equal(p.pipeline_ref, null);
});

test("overdue is the Tasks page's rule: the due DAY is before today, and no date is never late", () => {
  assert.equal(isOverdue({ due_at: day(-1) }, NOW), true);
  assert.equal(isOverdue({ due_at: day(0) }, NOW), false);
  assert.equal(isOverdue({ due_at: `${day(0)}T00:00:00Z` }, NOW), false);
  assert.equal(isOverdue({ due_at: day(3) }, NOW), false);
  assert.equal(isOverdue({ due_at: null }, NOW), false);
  assert.equal(isOverdue({ due_at: 'not a date' }, NOW), false);
});

test('only our own open, titled, late promises count as a rep\'s overdue tasks', () => {
  const rows = [
    { property: 'action_item.a', value: { title: 'Send the quote', status: 'open', owner_kind: 'user', due_at: day(-2) } },
    { property: 'action_item.b', value: { title: 'Send the quote', due_at: day(-2) } },             // status missing = open
    { property: 'action_item.c', value: { title: 'Sign the form', status: 'open', owner_kind: 'prospect', due_at: day(-2) } },
    { property: 'action_item.d', value: { title: 'Done already', status: 'done', due_at: day(-2) } },
    { property: 'action_item.e', value: { title: null, status: 'open', due_at: day(-2) } },
    { property: 'action_item.f', value: { title: 'Not due yet', status: 'open', due_at: day(2) } },
    { property: 'action_item.g', value: { title: 'No date', status: 'open', due_at: null } },
  ];
  assert.deepEqual(overdueOwnTasks(rows, NOW).map((r) => r.property), ['action_item.a', 'action_item.b']);
});

test("a rep's open deals, value and at-risk count follow Home's rule", () => {
  const rows = buildRepRows([
    deal('a', { value: 1000, last_activity_at: daysAgo(10) }),            // quiet 10 days: at risk
    deal('b', { value: 2000, last_activity_at: daysAgo(2), health_score: 40 }), // health under 50: at risk
    deal('c', { value: 4000, last_activity_at: daysAgo(2), health_score: 80 }),
    deal('d', { value: null, last_activity_at: null }),                     // never worked: not "quiet"
    deal('e', { owner_name: 'Bastian Orwell', value: 500 }),
  ], { now: NOW });
  const lucan = rows.find((r) => r.owner_name === 'Lucan Ferrow');
  assert.deepEqual(lucan, { owner_name: 'Lucan Ferrow', open_count: 4, open_value: 7000, at_risk: 2, at_risk_value: 3000, follow_ups_waiting: 0, overdue_tasks: 0 });
  assert.equal(rows[0].owner_name, 'Lucan Ferrow', 'biggest book first');
});

test('deals nobody owns get one row, last, so the team adds up to the pipeline', () => {
  const rows = buildRepRows([deal('a', { owner_name: null, value: 99999 }), deal('b', { value: 1 }), deal('c', { owner_name: '  ' })], { now: NOW });
  assert.equal(rows.at(-1).owner_name, null);
  assert.equal(rows.at(-1).open_count, 2);
  assert.equal(rows.reduce((n, r) => n + r.open_count, 0), 3);
});

test('follow-ups waiting land on their reviewer, by address first, then by name', () => {
  const rows = buildRepRows([deal('a'), deal('b', { owner_name: 'Bastian Orwell' })], {
    followUps: [
      { reviewer_name: 'Lucan Ferrow', reviewer_email: 'lucan@harborline.example' },
      { reviewer_name: ' lucan  ferrow ', reviewer_email: null },
      { reviewer_name: 'L. Ferrow', reviewer_email: 'lucan@harborline.example' },      // the address wins
      { reviewer_name: 'Halvard Strand', reviewer_email: 'halvard@harborline.example' },   // no open deals, still a rep
      { reviewer_name: null, reviewer_email: 'nobody@harborline.example' },          // placed by nothing: not counted
    ],
    now: NOW,
  });
  const by = Object.fromEntries(rows.map((r) => [r.owner_name, r.follow_ups_waiting]));
  assert.equal(by['Lucan Ferrow'], 3);
  assert.equal(by['Bastian Orwell'], 0);
  assert.equal(by['Halvard Strand'], 1);
  assert.ok(!('L. Ferrow' in by), 'a reviewer the address already placed is not a second rep');
  assert.equal(rows.length, 3);
});

test("overdue tasks land on whoever owes them: the title's promiser, then the address, then the name", () => {
  const emails = new Map([['marisol tennant', new Set(['marisol@harborline.example'])], ['lucan ferrow', new Set(['lucan@harborline.example'])]]);
  const t = (title, over = {}) => ({ value: { title, status: 'open', owner_kind: 'user', due_at: day(-3), ...over } });
  const rows = buildRepRows([deal('a'), deal('b', { owner_name: 'Marisol Tennant' }), deal('c', { owner_name: 'Edmund Larch' }), deal('d', { owner_name: 'Edmund Tarrow' })], {
    emails,
    tasks: [
      t('Marisol to add the logo back to the weekly digest', { owner_email: 'lucan@harborline.example' }), // promiser beats the thread's address
      t('Send the revised quote', { owner_email: 'LUCAN@harborline.example' }),
      t('Book the onboarding', { owner_name: 'Marisol Tennant' }),
      t('Call the GM', { owner_name: 'Marisol' }),                                   // a first name only one rep has
      t('Edmund to send the deck'),                                                 // two Edmunds: no answer, not counted
      t('Greg to sign the form', { owner_email: 'greg@customer.test' }),            // a customer's name and address: nobody's
    ],
    now: NOW,
  });
  const by = Object.fromEntries(rows.map((r) => [r.owner_name, r.overdue_tasks]));
  assert.equal(by['Marisol Tennant'], 3);
  assert.equal(by['Lucan Ferrow'], 1);
  assert.equal(by['Edmund Larch'], 0);
  assert.equal(by['Edmund Tarrow'], 0);
});

test('a rep reads their own row only, even with nothing open; an admin reads every row', () => {
  const open = [deal('a'), deal('b', { owner_name: 'Bastian Orwell' })];
  const mine = buildRepRows(open, { viewer: { names: ['Bastian Orwell'], emails: ['bastian@harborline.example'] }, now: NOW });
  assert.deepEqual(mine.map((r) => r.owner_name), ['Bastian Orwell']);
  const placedByAddress = buildRepRows(open, {
    viewer: { names: [], emails: ['bastian@harborline.example'] }, emails: new Map([['bastian orwell', new Set(['bastian@harborline.example'])]]), now: NOW,
  });
  assert.deepEqual(placedByAddress.map((r) => r.owner_name), ['Bastian Orwell']);
  const idle = buildRepRows(open, { viewer: { names: ['Halvard Strand'], emails: [] }, now: NOW });
  assert.deepEqual(idle, [{ owner_name: 'Halvard Strand', open_count: 0, open_value: 0, at_risk: 0, at_risk_value: 0, follow_ups_waiting: 0, overdue_tasks: 0 }]);
  assert.equal(buildRepRows(open, { viewer: null, now: NOW }).length, 2);
});

test('a read that failed is null on every row, never a reassuring 0', () => {
  const [row] = buildRepRows([deal('a')], { followUps: null, tasks: null, now: NOW });
  assert.equal(row.follow_ups_waiting, null);
  assert.equal(row.overdue_tasks, null);
  assert.equal(row.open_count, 1);
});

test('retention: ARR is MRR x 12; no MRR anywhere and no renewal dates are null, not 0', () => {
  const cs = {
    accounts: [
      { companyId: 'a', mrr: 1000, renewal_date: day(10) },
      { companyId: 'b', mrr: 500, renewal_date: day(61) },
      { companyId: 'c', mrr: null, renewal_date: day(-5) },
      { companyId: 'd', mrr: 250, renewal_date: null },
    ],
    counts: { active: 4, atRisk: 2, expansion: 3, churned: 1 },
    totals: { mrr: 1750, atRiskMrr: 600 },
    healthReady: true,
  };
  assert.deepEqual(retentionOf(cs, NOW), {
    arr: 21000, customers: 4, at_risk: 2, at_risk_arr: 7200, renewing_60d: 1, expansion_asks: 3, health_ready: true,
  });
  const unpriced = retentionOf({ accounts: [{ companyId: 'a', mrr: null, renewal_date: null }], counts: { active: 1, atRisk: 0, expansion: 0 }, totals: { mrr: 0, atRiskMrr: 0 }, healthReady: false }, NOW);
  assert.equal(unpriced.arr, null);
  assert.equal(unpriced.at_risk_arr, null);
  assert.equal(unpriced.renewing_60d, null);
  assert.equal(unpriced.customers, 1);
  assert.equal(retentionOf(null, NOW), null);
});

test('sections: the page asks for the fast two and the slow one apart; nothing asked is everything', () => {
  assert.deepEqual([...parseSections('pipeline,reps')], ['pipeline', 'reps']);
  assert.deepEqual([...parseSections(' Retention ')], ['retention']);
  assert.deepEqual([...parseSections('')], ['pipeline', 'reps', 'retention']);
  assert.deepEqual([...parseSections(undefined)], ['pipeline', 'reps', 'retention']);
  assert.deepEqual([...parseSections('bogus')], ['pipeline', 'reps', 'retention']);
});
