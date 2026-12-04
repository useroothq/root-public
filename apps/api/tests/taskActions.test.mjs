// Tasks made and moved by hand (Phase 3.7): what a new task, a snooze, a bulk close and "Close the
// loop" write. Pure: no DB.
//
// The invariants that matter: a hand-made task is the same action_item shape every other writer
// files; a snooze changes the date and nothing else; a bulk close is field for field the single
// PATCH; "Close the loop" pressed twice files once, to the CS owner on a customer and the AE
// otherwise, three working days out.
//
// Run: cd apps/api && node --test tests/taskActions.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  isDay, stableUuid, closeLoopExternalId, newTaskKeys, parseTaskId, parseNewTask, parseDue, parseBulk,
  newTaskValue, snoozedValue, statusValue, planBulk, loopOwner, closeLoopTitle, todayIn, addBusinessDays,
  BULK_MAX, TASK_SOURCE,
} from '../src/lib/taskActions.mjs';

const ACCOUNT = '11111111-1111-4111-8111-111111111111';
const PERSON = '22222222-2222-4222-8222-222222222222';
const DEAL = '33333333-3333-4333-8333-333333333333';
const CLIENT = '44444444-4444-4444-8444-444444444444';
const NOW = '2026-10-02T15:00:00.000Z';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// ── Dates ────────────────────────────────────────────────────────────────────

test('a due date is a real calendar day, nothing else', () => {
  assert.equal(isDay('2026-10-06'), true);
  assert.equal(isDay('2028-02-29'), true);
  assert.equal(isDay('2026-02-30'), false);
  assert.equal(isDay('2026-13-01'), false);
  assert.equal(isDay('2026-10-6'), false);
  assert.equal(isDay('next monday'), false);
  assert.equal(isDay(null), false);
});

test('three working days skips the weekend', () => {
  assert.equal(addBusinessDays('2026-10-02', 3), '2026-10-07'); // Fri -> Wed
  assert.equal(addBusinessDays('2026-10-03', 3), '2026-10-07'); // Sat -> Wed
  assert.equal(addBusinessDays('2026-10-04', 3), '2026-10-07'); // Sun -> Wed
  assert.equal(addBusinessDays('2026-10-05', 3), '2026-10-08'); // Mon -> Thu
  assert.equal(addBusinessDays('2026-12-30', 3), '2027-01-04'); // Wed -> Mon, across the year
  assert.equal(addBusinessDays('2026-10-05', 0), '2026-10-05');
});

test('"today" is the workspace\'s day, not the server\'s', () => {
  const instant = new Date('2026-10-03T02:30:00Z'); // still Oct 2 in Vancouver
  assert.equal(todayIn('America/Vancouver', instant), '2026-10-02');
  assert.equal(todayIn('Asia/Kolkata', instant), '2026-10-03');
  assert.equal(todayIn(undefined, instant), '2026-10-03');
  assert.equal(todayIn('Not/AZone', instant), '2026-10-03');
});

// ── Keys ─────────────────────────────────────────────────────────────────────

test('close the loop is keyed by topic and account, so a second click files nothing', () => {
  const source = { kind: 'close_loop', key: 'bug|t1' };
  const a = newTaskKeys({ source, entityId: ACCOUNT });
  const b = newTaskKeys({ source, entityId: ACCOUNT });
  assert.deepEqual(a, b);
  assert.equal(a.externalId, closeLoopExternalId('bug|t1', ACCOUNT));
  assert.equal(a.externalId, `close_loop:bug|t1:${ACCOUNT}`);
  assert.match(a.property, /^action_item\.manual_/);
  assert.match(a.property.slice('action_item.manual_'.length), UUID);
  // Another account, another topic: another task.
  assert.notEqual(newTaskKeys({ source, entityId: PERSON }).property, a.property);
  assert.notEqual(newTaskKeys({ source: { kind: 'close_loop', key: 'bug|t2' }, entityId: ACCOUNT }).property, a.property);
});

test('a stable uuid is a function of its key and looks like a uuid', () => {
  assert.equal(stableUuid('x'), stableUuid('x'));
  assert.notEqual(stableUuid('x'), stableUuid('y'));
  assert.match(stableUuid('x'), UUID);
  assert.equal(stableUuid('x')[14], '5');
});

test('a manual task takes the page\'s id when it sent one, so a retry lands once', () => {
  const k = newTaskKeys({ source: { kind: 'manual' }, entityId: ACCOUNT, clientId: CLIENT });
  assert.equal(k.property, `action_item.manual_${CLIENT}`);
  assert.equal(k.externalId, `manual:${CLIENT}`);
  const fresh1 = newTaskKeys({ source: { kind: 'manual' }, entityId: ACCOUNT });
  const fresh2 = newTaskKeys({ source: { kind: 'manual' }, entityId: ACCOUNT });
  assert.notEqual(fresh1.property, fresh2.property);
  assert.match(fresh1.property.slice('action_item.manual_'.length), UUID);
  // A client id that is not a uuid is ignored rather than spliced into a property key.
  assert.match(newTaskKeys({ source: { kind: 'manual' }, entityId: ACCOUNT, clientId: '../x' }).property.slice(19), UUID);
});

test('a task id splits back into entity and property, and nothing else passes', () => {
  assert.deepEqual(parseTaskId(`${ACCOUNT}:action_item.meeting_9_0`), { entityId: ACCOUNT, property: 'action_item.meeting_9_0' });
  // Properties can carry colons of their own; only the first one splits.
  assert.deepEqual(parseTaskId(`${ACCOUNT}:action_item.email_a:b`), { entityId: ACCOUNT, property: 'action_item.email_a:b' });
  assert.equal(parseTaskId(`${ACCOUNT}:name`), null);
  assert.equal(parseTaskId('not-a-uuid:action_item.x'), null);
  assert.equal(parseTaskId('action_item.x'), null);
  assert.equal(parseTaskId(42), null);
});

// ── Requests ─────────────────────────────────────────────────────────────────

test('a new task needs a title and an entity; the rest is optional and checked', () => {
  assert.equal(parseNewTask({ entityId: ACCOUNT }).error, 'title_required');
  assert.equal(parseNewTask({ title: '   ', entityId: ACCOUNT }).error, 'title_required');
  assert.equal(parseNewTask({ title: 'Call Dana' }).error, 'entity_id_required');
  assert.equal(parseNewTask({ title: 'Call Dana', entityId: ACCOUNT, due_at: 'Friday' }).error, 'invalid_due_at');
  assert.equal(parseNewTask({ title: 'Call Dana', entityId: ACCOUNT, deal_id: 'd1' }).error, 'invalid_deal_id');
  assert.equal(parseNewTask({ title: 'Call Dana', entityId: ACCOUNT, source: { kind: 'crm' } }).error, 'invalid_source');
  assert.equal(parseNewTask({ title: 'x', entityId: ACCOUNT, source: { kind: 'close_loop' } }).error, 'source_key_required');
  assert.equal(parseNewTask({ title: 'x', entityId: ACCOUNT, owner_email: 'dana' }).error, 'invalid_owner_email');
  assert.equal(parseNewTask({ title: 'x', entityId: ACCOUNT, owner_user_id: 'u1' }).error, 'invalid_owner_user_id');

  const { input } = parseNewTask({ title: '  Send   the deck ', entityId: ACCOUNT, due_at: '2026-10-06', deal_id: DEAL, owner_email: 'Marisol@Harborline.example' });
  assert.equal(input.title, 'Send the deck');
  assert.equal(input.dueAt, '2026-10-06');
  assert.equal(input.dealId, DEAL);
  assert.deepEqual(input.source, { kind: 'manual', key: null, title: null });
  assert.equal(input.ownerEmail, 'marisol@harborline.example');
  assert.equal(parseNewTask({ title: 'x', entityId: ACCOUNT, due_at: '' }).input.dueAt, null);
});

test('a reschedule is a day, or null to take the date off', () => {
  assert.deepEqual(parseDue({ due_at: '2026-10-05' }), { dueAt: '2026-10-05' });
  assert.deepEqual(parseDue({ due_at: null }), { dueAt: null });
  assert.equal(parseDue({}).error, 'due_at_required');
  assert.equal(parseDue({ due_at: 'tomorrow' }).error, 'invalid_due_at');
});

test('a bulk request is capped, de-duplicated, and refuses rather than truncates', () => {
  assert.equal(parseBulk({ ids: ['a'], status: 'closed' }).error, 'invalid_status');
  assert.equal(parseBulk({ ids: [], status: 'done' }).error, 'ids_required');
  const many = Array.from({ length: BULK_MAX + 1 }, (_, i) => `${ACCOUNT}:action_item.x_${i}`);
  assert.deepEqual(parseBulk({ ids: many, status: 'done' }), { error: 'too_many_ids', max: BULK_MAX });
  const ok = parseBulk({ ids: [`${ACCOUNT}:action_item.a`, `${ACCOUNT}:action_item.a`, 'junk'], status: 'done' });
  assert.equal(ok.ids.length, 2);
  assert.equal(ok.ids[1].parsed, null);
});

// ── Values ───────────────────────────────────────────────────────────────────

test('a hand-made task is the action_item shape every other writer files', () => {
  const v = newTaskValue({ title: 'Send the deck', dueAt: '2026-10-06', dealId: DEAL, owner: { email: 'me@x.example', name: 'Me' }, createdBy: CLIENT, now: NOW });
  // The provenance block, present even as nulls, so a reader never meets a missing key.
  for (const k of ['description', 'for_name', 'for_entity_id', 'asked_by', 'source_title', 'source_url', 'occurred_at', 'deal_id', 'deal_link']) {
    assert.ok(k in v, `${k} missing`);
  }
  assert.equal(v.owner_kind, 'user');
  assert.equal(v.status, 'open');
  assert.equal(v.due_at, '2026-10-06');
  assert.equal(v.due_phrase, null);
  assert.equal(v.source_type, 'manual');
  assert.equal(v.source_url, null);
  assert.equal(v.deal_id, DEAL);
  assert.equal(v.deal_link, 'filed');
  assert.equal(v.owner_email, 'me@x.example');
  assert.equal(v.occurred_at, NOW);
  assert.equal(newTaskValue({ title: 'x', now: NOW }).deal_link, null);
});

test('a task from a topic links back to the topic', () => {
  const v = newTaskValue({ title: 'Tell Larkfield Toyota the loaner booking fix is live', source: { kind: 'close_loop', key: 'feature|t7', title: 'loaner booking' }, now: NOW });
  assert.equal(v.source_type, 'close_loop');
  assert.equal(v.source_id, 'feature|t7');
  assert.equal(v.source_title, 'loaner booking');
  assert.equal(v.source_url, '/insights/feature%7Ct7');
});

test('a snooze changes the date and nothing else', () => {
  const prev = {
    title: 'Send the questionnaire', status: 'done', completed_at: NOW, completed_by: 'user', quote: 'Can you send it?',
    due_at: '2026-09-01', due_phrase: 'by end of week', source_type: 'meeting', source_id: 'm1', deal_id: DEAL,
  };
  const next = snoozedValue(prev, '2026-10-06', NOW);
  assert.deepEqual({ ...next, due_at: prev.due_at, due_phrase: prev.due_phrase, due_set_by: undefined, due_set_at: undefined }, { ...prev, due_set_by: undefined, due_set_at: undefined });
  assert.equal(next.due_at, '2026-10-06');
  assert.equal(next.due_phrase, null);
  assert.equal(next.due_set_by, 'user');
  assert.equal(snoozedValue(prev, null, NOW).due_at, null);
  assert.equal(prev.due_at, '2026-09-01', 'the previous value is not mutated');
});

test('closing by hand writes what the single PATCH writes', () => {
  const done = statusValue({ title: 't', status: 'open', completed_evidence: { quote: 'q' } }, 'done', NOW);
  assert.equal(done.status, 'done');
  assert.equal(done.completed_at, NOW);
  assert.equal(done.completed_reason, 'you marked it done');
  assert.equal(done.completed_by, 'user');
  assert.equal(done.completed_evidence, null);
  assert.equal(done.reopened_at, null);

  const reopened = statusValue({ title: 't', status: 'done', completed_at: NOW, completed_evidence: { quote: 'q' } }, 'open', NOW);
  assert.equal(reopened.status, 'open');
  assert.equal(reopened.completed_at, null);
  assert.deepEqual(reopened.completed_evidence, { quote: 'q' });
  assert.equal(reopened.reopened_at, NOW, 'reopening a closed task is a verdict on the close');
  assert.equal(statusValue({ status: 'open', reopened_at: 'earlier' }, 'open', NOW).reopened_at, 'earlier');
});

test('the single PATCH writes through statusValue (one rule, every route)', async () => {
  // It used to spell the fields out inline and this test pinned them line by line. Since GET-830
  // the single PATCH, the bulk route and the public API all call the one core statusValue.
  const src = await readFile(new URL('../src/routes/api/tasks.mjs', import.meta.url), 'utf8');
  const patch = src.slice(src.indexOf("tasksRouter.patch('/:entityId/:property',"), src.indexOf('// ─── Tasks made and moved by hand'));
  // Ignore (a done with a reason) goes through it too, as 'done'.
  assert.match(patch, /statusValue\(prev, (status|ignored \? 'done' : status), /, 'PATCH no longer writes through statusValue');
  assert.ok(!patch.includes("completed_reason: status === 'done'"), 'PATCH spells the fields out again: use statusValue');
});

test('a bulk close answers for every id and writes only the ones that exist', () => {
  const asked = parseBulk({ ids: [`${ACCOUNT}:action_item.a`, `${PERSON}:action_item.b`, 'junk'], status: 'done' }).ids;
  const rows = [{ id: 7, entity_id: ACCOUNT, property: 'action_item.a', value: { title: 'a', status: 'open' } }];
  const { writes, results } = planBulk(asked, rows, 'done', NOW);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].claimId, 7);
  assert.deepEqual(writes[0].value, statusValue(rows[0].value, 'done', NOW));
  assert.deepEqual(results, [
    { id: `${ACCOUNT}:action_item.a`, ok: true, status: 'done' },
    { id: `${PERSON}:action_item.b`, ok: false, error: 'not_found' },
    { id: 'junk', ok: false, error: 'invalid_id' },
  ]);
});

// ── Closing the loop ─────────────────────────────────────────────────────────

test('a customer is told by its CS owner; anyone else by its AE; never merged', () => {
  const ae = { owner_name: 'Jordan Reyes', owner_email: 'Jordan@x.example' };
  assert.deepEqual(loopOwner({ ...ae, cs: { status: 'client', owner_name: 'Lena Quist', owner_email: 'lena@x.example' } }),
    { name: 'Lena Quist', email: 'lena@x.example', role: 'cs' });
  // A customer with no CS owner recorded goes to the AE, not to a guess.
  assert.deepEqual(loopOwner({ ...ae, cs: { status: 'client' } }), { name: 'Jordan Reyes', email: 'jordan@x.example', role: 'ae' });
  // A prospect, or a customer who cancelled, is the AE's, even with a CS owner on the bag.
  assert.equal(loopOwner({ ...ae, cs: { status: 'prospect', owner_name: 'Lena Quist' } }).role, 'ae');
  assert.equal(loopOwner({ ...ae, cs: { status: 'cancelled', owner_name: 'Lena Quist' } }).role, 'ae');
  assert.equal(loopOwner({ ...ae, cs: null, won_deals: 2 }).role, 'ae');
  assert.equal(loopOwner({ cs: null }), null);
  assert.equal(loopOwner(undefined), null);
});

test('the close-the-loop task says what to tell whom', () => {
  assert.equal(closeLoopTitle('Larkfield Toyota', 'loaner booking'), 'Tell Larkfield Toyota the loaner booking fix is live');
  assert.equal(closeLoopTitle('Larkfield Toyota', null), 'Tell Larkfield Toyota the fix is live');
});

test('every hand-made task shares one dedup namespace', () => {
  assert.equal(TASK_SOURCE, 'root:task');
});

test('a promise with no date is due a week after the call, marked estimated; a said or set date wins (GET-1174)', async () => {
  const { dueOf } = await import('../src/lib/taskActions.mjs');
  assert.deepEqual(dueOf({ status: 'open', occurred_at: '2026-06-16T17:00:00Z' }), { due_at: '2026-06-23', due_estimated: true });
  assert.deepEqual(dueOf({ status: 'open', due_at: '2026-07-01', occurred_at: '2026-06-16T17:00:00Z' }), { due_at: '2026-07-01', due_estimated: false });
  assert.deepEqual(dueOf({ status: 'open' }, '2026-10-01T09:00:00Z'), { due_at: '2026-10-08', due_estimated: true });
  assert.deepEqual(dueOf({ status: 'done', occurred_at: '2026-06-16T17:00:00Z' }), { due_at: null, due_estimated: false });
  assert.deepEqual(dueOf({ status: 'open' }), { due_at: null, due_estimated: false });
});
