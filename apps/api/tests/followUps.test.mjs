// The follow-up card: what the page reads, what Approve files, and what each button does from
// each status. Pure: no DB.
//
// The invariants that matter: a card files only the tasks it proposed, never one already on Tasks,
// a dropped one only when the rep restored it, onto the deal the rep chose and in the same
// action_item shape the call scorer writes; and acting twice is the same as acting once.
//
// Run: cd apps/api && node --test tests/followUps.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  parseStatuses, normalizeContent, sortMeetings, shapeCard, toRecommendation, reviewerMatcher,
  approveDecision, skipDecision, attributionDecision, needsAttribution, resolveAttributionChoice,
  planApproval, taskObservation, taskKey, phraseDue,
} from '../src/routes/api/followUps.mjs';

const FU = '0b5f2a8e-3c1d-4e7f-9a2b-1c3d5e7f9a0b';
const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const DEAL_A = '22222222-2222-4222-8222-222222222222';
const DEAL_B = '33333333-3333-4333-8333-333333333333';

const content = () => ({
  summary: 'Demo and pricing call. They want the pilot quote by Friday.',
  tasks: [
    { id: 't1', text: 'Send the pilot quote', due: '2026-10-09', due_phrase: 'by Friday', on: true, quote: 'Can we see a quote by Friday?', stated_by: 'them' },
    { id: 't2', text: 'Book the infosec review', due: null, on: false },
    { id: 't3', text: 'Share the success criteria', due: null, on: true, existing: true },
    { id: 't4', text: 'Send the standard pricing sheet', due: null, on: false, dropped: 'The Oct 3 call asked for a pilot quote instead.' },
    { id: '', text: 'no id, never shown' },
  ],
  updates: [
    { id: 'u1', label: 'Next step', value: 'Pilot quote by Friday', on: true },
    { id: 'u2', label: 'Note', value: '   ', on: true },
  ],
  email: { to: ['dana@acme.test'], subject: 'Pilot quote', body: 'Hi Dana,\n\nThe quote follows.' },
  attribution: null,
  deal_change: null,
  worker_extra: 'kept',
});

const row = (over = {}) => ({
  id: FU, workspace_id: 'ws1', account_entity_id: ACCOUNT, deal_entity_id: DEAL_A, status: 'ready',
  meeting_keys: ['fathom:2', 'fathom:1'],
  meetings: [
    { key: 'fathom:2', source: 'fathom', kind: 'Call', title: 'Pricing call', at: '2026-10-03T15:00:00Z' },
    { key: 'fathom:1', source: 'fathom', kind: 'Demo', title: 'Platform demo', at: '2026-10-01T15:00:00Z' },
  ],
  content: content(), reviewer_name: 'Marisol Tennant', reviewer_email: 'marisol@acme.test',
  decided_by: null, decided_at: null, verdict: null,
  created_at: '2026-10-01T16:00:00Z', updated_at: '2026-10-03T16:00:00Z',
  ...over,
});

// ── Reading ──────────────────────────────────────────────────────────────────

test('status param: a list of known statuses; nothing usable means every live one, never merged', () => {
  assert.deepEqual(parseStatuses('ready'), ['ready']);
  assert.deepEqual(parseStatuses('ready, approved,bogus'), ['ready', 'approved']);
  assert.deepEqual(parseStatuses(undefined), ['ready', 'approved', 'synced', 'skipped']);
  assert.deepEqual(parseStatuses('bogus'), ['ready', 'approved', 'synced', 'skipped']);
  assert.deepEqual(parseStatuses('merged'), ['merged'], 'asked for by name, it is returned');
});

test('content normalizes: tasks need an id and text, `on` defaults to ticked, blank updates go', () => {
  const n = normalizeContent({ tasks: [{ id: 1, text: ' Do it ' }, { id: 'x' }, null], updates: [{ id: 'u', value: '' }] });
  assert.equal(n.tasks.length, 1);
  assert.deepEqual([n.tasks[0].id, n.tasks[0].text, n.tasks[0].on, n.tasks[0].existing, n.tasks[0].dropped], ['1', 'Do it', true, false, null]);
  assert.deepEqual(n.updates, []);
  assert.equal(n.email, null);
  assert.equal(n.attribution, null, 'a question with no options is no question');
  assert.deepEqual(normalizeContent(null).tasks, [], 'a card with no content still draws');
});

test('meetings read oldest first, so the last one is the call that just ran', () => {
  assert.deepEqual(sortMeetings(row().meetings).map((m) => m.kind), ['Demo', 'Call']);
});

test('a GET row: the content at the top level, the account, the deal as HubSpot has it, links', () => {
  const card = shapeCard(row({ content: { ...content(), deal_change: { reason: 'Close date passed', deal_id: DEAL_A } } }), {
    account: { name: 'Acme', domain: 'acme.test' },
    deal: { entity_id: DEAL_A, name: 'Acme · Platform', stage: 'Proposal sent', pipeline_value: '42000', close_date: '2026-10-20T00:00:00+00:00' },
    dealUrl: 'https://hs/deal/1', changeUrl: 'https://hs/deal/1',
  });
  assert.equal(card.id, FU);
  assert.equal(card.status, 'ready');
  assert.deepEqual(card.account, { id: ACCOUNT, name: 'Acme', domain: 'acme.test' });
  assert.equal(card.deal_id, DEAL_A);
  assert.equal(card.reviewer_name, 'Marisol Tennant');
  assert.equal(card.summary, content().summary);
  assert.equal(card.tasks.length, 4, 'the id-less task is dropped');
  assert.equal(card.updates.length, 1);
  assert.equal(card.worker_extra, 'kept', 'unknown worker fields pass through (the contract spreads content)');
  assert.deepEqual(card.crm, { deal: 'Acme · Platform', stage: 'Proposal sent', amount: 42000, close_date: '2026-10-20', url: 'https://hs/deal/1' });
  assert.deepEqual(card.deal_change, { reason: 'Close date passed', deal_id: DEAL_A, url: 'https://hs/deal/1' });
  assert.equal(card.hubspot_url, 'https://hs/deal/1');
  assert.equal(card.meetings[1].title, 'Pricing call');
  assert.ok(!('reviewer_email' in card), 'the reviewer is named, their address is not sent');
});

test('a card with no deal says so: crm and hubspot_url are null, not a guess', () => {
  const card = shapeCard(row({ deal_entity_id: null }), { account: null });
  assert.equal(card.crm, null);
  assert.equal(card.hubspot_url, null);
  assert.deepEqual(card.account, { id: ACCOUNT, name: null, domain: null });
});

test('as a Home recommendation: fu: id, follow_up_call, the latest meeting, the card as `followup`', () => {
  const card = shapeCard(row({ content: { ...content(), deal_change: { reason: 'Stage should move', deal_id: null } } }), {
    account: { name: 'Acme', domain: 'acme.test' }, changeUrl: 'https://hs/deal/9',
  });
  const r = toRecommendation(card);
  assert.equal(r.id, `fu:${FU}`);
  assert.equal(r.kind, 'follow_up_call');
  assert.equal(r.title, 'Send the follow-up to Acme');
  assert.equal(r.why, content().summary);
  assert.equal(r.when, '2026-10-03T15:00:00Z');
  assert.equal(r.entity_id, ACCOUNT);
  assert.deepEqual(r.account, { id: ACCOUNT, name: 'Acme', domain: 'acme.test' });
  assert.equal(r.followup.status, 'ready');
  assert.equal(r.followup.follow_up_id, FU);
  assert.deepEqual(r.followup.meeting, { kind: 'Call', at: '2026-10-03T15:00:00Z', title: 'Pricing call' });
  assert.equal(r.followup.meetings.length, 2, 'a merged card carries every meeting');
  assert.deepEqual(r.followup.deal_change, { reason: 'Stage should move', url: 'https://hs/deal/9' });
  assert.equal(r.followup.tasks.length, 4);
  assert.equal(r.followup.crm, null);
});

test('whose cards: no owner sees all; an owner matches by name or email, case-blind; an empty one matches none', () => {
  const r = { reviewer_name: 'Marisol Tennant', reviewer_email: 'Marisol@Acme.test' };
  assert.equal(reviewerMatcher(null)(r), true);
  assert.equal(reviewerMatcher({ names: [], emails: ['marisol@acme.test'] })(r), true);
  assert.equal(reviewerMatcher({ names: ['marisol tennant'], emails: [] })(r), true);
  assert.equal(reviewerMatcher({ names: ['Lucan Ferrow'], emails: ['lucan@acme.test'] })(r), false);
  assert.equal(reviewerMatcher({ names: [], emails: [] })(r), false, 'mine, unplaced: an empty book, not the team');
  assert.equal(reviewerMatcher({ names: ['Marisol Tennant'], emails: [] })({ reviewer_name: null, reviewer_email: null }), false);
});

// ── Deciding ─────────────────────────────────────────────────────────────────

test('approve twice is approve once; a skipped card can still be approved; a merged one is gone', () => {
  assert.equal(approveDecision('ready'), 'write');
  assert.equal(approveDecision('skipped'), 'write');
  assert.equal(approveDecision('approved'), 'unchanged');
  assert.equal(approveDecision('synced'), 'unchanged');
  assert.equal(approveDecision('merged'), 'gone');
});

test('skip twice is skip once; skipping a decided card is refused', () => {
  assert.equal(skipDecision('ready'), 'write');
  assert.equal(skipDecision('skipped'), 'unchanged');
  assert.equal(skipDecision('approved'), 'conflict');
  assert.equal(skipDecision('synced'), 'conflict');
  assert.equal(skipDecision('merged'), 'gone');
});

test('which deal can be answered until the card is decided', () => {
  assert.equal(attributionDecision('ready'), 'write');
  assert.equal(attributionDecision('skipped'), 'write');
  assert.equal(attributionDecision('approved'), 'conflict');
  assert.equal(attributionDecision('merged'), 'gone');
});

const asked = (chosen = null) => ({
  ...content(),
  attribution: {
    question: 'Which deal was this call about?', chosen,
    options: [{ id: DEAL_A, name: 'Platform', value: 42000, stage: 'Proposal sent' }, { id: DEAL_B, name: 'Seats', value: 9000, stage: 'Discovery' }],
  },
});

test('an unanswered "which deal?" blocks approval; an answered one does not', () => {
  assert.equal(needsAttribution(asked()), true);
  assert.equal(needsAttribution(asked(DEAL_B)), false);
  assert.equal(needsAttribution(asked('neither')), false);
  assert.equal(needsAttribution(content()), false);
});

test('an answer is one of the card\'s own deals, "both" or "neither"; anything else is refused', () => {
  assert.deepEqual(resolveAttributionChoice(asked(), DEAL_B), { chosen: DEAL_B, dealId: DEAL_B });
  assert.deepEqual(resolveAttributionChoice(asked(), 'both'), { chosen: 'both', dealId: null });
  assert.deepEqual(resolveAttributionChoice(asked(), 'neither'), { chosen: 'neither', dealId: null });
  assert.equal(resolveAttributionChoice(asked(), '44444444-4444-4444-8444-444444444444').error, 'not_an_option');
  assert.equal(resolveAttributionChoice(asked(), '').error, 'choice_required');
  assert.equal(resolveAttributionChoice(content(), DEAL_A).error, 'no_attribution_question');
  const loose = { attribution: { options: [{ id: 'dl-05', name: 'Ops' }] } };
  assert.deepEqual(resolveAttributionChoice(loose, 'dl-05'), { chosen: 'dl-05', dealId: null }, 'not a deal id: answered, filed on no deal');
});

// ── Approving ────────────────────────────────────────────────────────────────

test('approve files only the ticked tasks the card proposed: never an existing one, a dropped one only when restored', () => {
  const plan = planApproval(content(), {
    tasks: [
      { id: 't1', text: 'Send the pilot quote', due: '2026-10-09' },
      { id: 't3', text: 'Share the success criteria' },       // already on Tasks
      { id: 't4', text: 'Send the standard pricing sheet' },  // dropped, not restored
      { id: 'tX', text: 'A task the card never proposed' },
      { id: 't1', text: 'twice' },
    ],
    updates: ['u1', 'u2', 'nope', 'u1'],
    email: { subject: 'Pilot quote', body: 'Hi Dana,\n\nThe quote follows.' },
  });
  assert.deepEqual(plan.tasks.map((t) => t.task.id), ['t1']);
  assert.deepEqual(plan.updates, ['u1'], 'u2 has no value, so the card never offered it');
  assert.equal(plan.verdict.email_edited, false);

  const restored = planApproval(content(), { tasks: [{ id: 't4', text: 'Send the standard pricing sheet', restored: true }] });
  assert.deepEqual(restored.tasks.map((t) => t.task.id), ['t4']);
});

test('the verdict is the learning label: proposed, ticked, edited, and what Phase 4 will send', () => {
  const plan = planApproval(content(), {
    tasks: [{ id: 't1', text: 'Send the pilot quote and the SOC 2 report', due: '2026-10-09' }, { id: 't2', text: 'Book the infosec review', due: '2026-10-12' }],
    updates: ['u1'],
    email: { subject: 'Pilot quote', body: 'Hi Dana, here it is.' },
  });
  assert.deepEqual(plan.verdict, {
    tasks_proposed: 2, tasks_ticked: 2, tasks_edited: 2, updates_ticked: 1, email_edited: true,
    task_ids: ['t1', 't2'], update_ids: ['u1'], email: { subject: 'Pilot quote', body: 'Hi Dana, here it is.' },
  });
  assert.equal(plan.tasks[0].text, 'Send the pilot quote and the SOC 2 report');
  assert.equal(plan.tasks[1].due, '2026-10-12');
});

test('an empty edit keeps the proposed text; a bad date keeps the proposed date; an empty body files nothing', () => {
  const plan = planApproval(content(), { tasks: [{ id: 't1', text: '   ', due: 'next week' }] });
  assert.equal(plan.tasks[0].text, 'Send the pilot quote');
  assert.equal(plan.tasks[0].due, '2026-10-09');
  assert.equal(plan.tasks[0].edited, false);
  const none = planApproval(content(), undefined);
  assert.deepEqual([none.tasks, none.updates, none.email], [[], [], null]);
  assert.equal(none.verdict.tasks_ticked, 0);
});

test('a card with no email records none, whatever the page sent', () => {
  const plan = planApproval({ ...content(), email: null }, { email: { subject: 'x', body: 'y' } });
  assert.equal(plan.email, null);
  assert.equal(plan.verdict.email_edited, false);
});

test('an approved task is the call scorer\'s action_item shape, owned by the approver, on the chosen deal', () => {
  const task = normalizeContent(content()).tasks[0];
  const obs = taskObservation({
    workspaceId: 'ws1', followUpId: FU, entityId: ACCOUNT, task, text: task.text, due: task.due,
    meeting: { kind: 'Call', title: 'Pricing call', at: '2026-10-03T15:00:00Z' },
    dealId: DEAL_A, approver: { name: 'Marisol Tennant', email: 'marisol@acme.test' }, at: '2026-10-03T17:00:00Z',
  });
  assert.equal(obs.property, `action_item.followup_${FU}_t1`);
  assert.equal(obs.kind, 'state');
  assert.equal(obs.entityId, ACCOUNT);
  assert.equal(obs.source, 'root:follow_up');
  assert.equal(obs.method, 'manual');
  assert.equal(obs.externalId, `${FU}:t1`, 'a retry or a double click lands once');
  const v = obs.value;
  for (const k of ['description', 'for_name', 'for_entity_id', 'asked_by', 'source_url']) assert.ok(k in v, `provenance field ${k} present`);
  assert.equal(v.title, 'Send the pilot quote');
  assert.equal(v.owner_kind, 'user');
  assert.equal(v.status, 'open');
  assert.equal(v.due_at, '2026-10-09');
  assert.equal(v.due_phrase, 'by Friday');
  assert.equal(v.quote, 'Can we see a quote by Friday?');
  assert.equal(v.stated_by, 'them');
  assert.equal(v.source_type, 'follow_up');
  assert.equal(v.source_id, FU);
  assert.equal(v.source_title, 'Pricing call');
  assert.equal(v.occurred_at, '2026-10-03T15:00:00Z');
  assert.equal(v.deal_id, DEAL_A);
  assert.equal(v.deal_link, 'filed');
  assert.equal(v.owner_email, 'marisol@acme.test');
  assert.equal(v.owner_name, 'Marisol Tennant');
});

test('no deal, no link; a moved date drops the phrase it no longer matches', () => {
  const task = normalizeContent(content()).tasks[0];
  const plan = planApproval(content(), { tasks: [{ id: 't1', text: task.text, due: '2026-10-20' }] });
  assert.equal(plan.tasks[0].dueEdited, true);
  const v = taskObservation({ workspaceId: 'ws1', followUpId: FU, entityId: ACCOUNT, task, text: task.text, due: '2026-10-20', dueEdited: true, meeting: null, dealId: null, approver: null, at: 'now' }).value;
  assert.equal(v.deal_id, null);
  assert.equal(v.deal_link, null);
  assert.equal(v.due_at, '2026-10-20');
  assert.equal(v.due_phrase, null);
  assert.equal(v.source_title, null);
  assert.equal(v.owner_email, null);
});

test('the engine\'s due phrase becomes a date against the MEETING\'s day, as the call scorer does', () => {
  // The worker writes due: null and a phrase; approving a day later must not move the date a day.
  assert.equal(phraseDue('in 2 days', '2026-10-01T15:00:00Z', 'UTC', 'Send the pilot quote'), '2026-10-03');
  assert.equal(phraseDue(null, '2026-10-01T15:00:00Z', 'UTC', 'x'), null);
  assert.equal(phraseDue('in 2 days', null, 'UTC', 'x'), null, 'no meeting date, no guess');
  assert.equal(phraseDue('gibberish', '2026-10-01T15:00:00Z', 'UTC', 'x'), null);
  const kept = taskObservation({ workspaceId: 'ws1', followUpId: FU, entityId: ACCOUNT,
    task: { id: 't9', text: 'Send it', due: null, due_phrase: 'in 2 days' }, text: 'Send it', due: '2026-10-03',
    meeting: null, dealId: null, approver: null, at: 'now' }).value;
  assert.deepEqual([kept.due_at, kept.due_phrase], ['2026-10-03', 'in 2 days'], 'a computed date keeps the phrase it came from');
});

test('a task id from a model is made safe for a property key', () => {
  assert.equal(taskKey('t1'), 't1');
  assert.equal(taskKey('task 2/3:a'), 'task_2_3_a');
});

// ── Home ─────────────────────────────────────────────────────────────────────

test('Home: the engine\'s cards lead, the flag-based follow-ups follow, and the count holds both', async () => {
  const src = await readFile(new URL('../src/routes/api/home.mjs', import.meta.url), 'utf8');
  assert.match(src, /\[\.\.\.followUpCards\.map\(toRecommendation\), \.\.\.recs\.map\(shape\)\]/);
  assert.match(src, /follow_ups_ready: recommendations\.filter\(\(r\) => r\.kind === 'follow_up_call'\)\.length/);
  assert.match(src, /loadFollowUpCards\(supabase, ws, req, \{ scope, statuses: \['ready'\] \}\)/);
});
