import test from 'node:test';
import assert from 'node:assert/strict';
import { counterpartOf } from '../src/cloud/lib/taskCounterpart.mjs';

const people = [
  { id: 'p1', first_name: 'Ziggy', last_name: 'Marlow', company_id: 'c1' },
  { id: 'p2', first_name: 'Dana', last_name: 'Holt', company_id: null },
  { id: 'p3', first_name: 'Dana', last_name: 'Reyes', company_id: 'c2' },
  { id: 'p4', first_name: 'Al', last_name: 'Short', company_id: 'c2' },
];
const companies = [{ id: 'c1', name: 'Quillfeather' }, { id: 'c2', name: 'Brightwell Labs' }];

test('names the one contact a task mentions by first name', () => {
  assert.equal(counterpartOf('Talk with Ziggy tomorrow; document everything', people, companies).contact?.id, 'p1');
});

test('two contacts by one first name: no guess, unless the full name settles it', () => {
  assert.equal(counterpartOf('Send Dana the deck', people, companies).contact, null);
  assert.equal(counterpartOf('Send Dana Reyes the deck', people, companies).contact?.id, 'p3');
});

test('a company name alone gives the account', () => {
  const r = counterpartOf('Send Quillfeather the documentation for review', people, companies);
  assert.equal(r.contact, null);
  assert.equal(r.company?.id, 'c1');
  assert.equal(counterpartOf('Demo for brightwell labs next week', people, companies).company?.id, 'c2');
});

test('short names and partial words never match', () => {
  assert.deepEqual(counterpartOf('Always ship it', people, companies), { contact: null, company: null });
  assert.deepEqual(counterpartOf('Zigzag through the backlog', people, companies), { contact: null, company: null });
  assert.deepEqual(counterpartOf('Document every deployment step.', people, companies), { contact: null, company: null });
});

import { taskContactOf } from '../src/cloud/lib/taskCounterpart.mjs';

const team = [
  { id: 'k', first_name: 'Kormakur', last_name: 'Arthursson', email: 'ka@partner.example', company_id: 'c9' },
  { id: 'a', first_name: 'Rhea', last_name: 'Sethi', email: 'rhea@example.com', company_id: null },
  { id: 'b', first_name: 'Bennet', last_name: 'Glinder', email: 'bennet@example.com', company_id: null },
];

test('the person a task is filed on is its contact, teammates included (GET-1331)', () => {
  const r = taskContactOf({ entity_id: 'k', title: 'Add a bug-report option in settings today', owner_name: 'Bennet Glinder' }, team);
  assert.equal(r.contact?.id, 'k');
});

test('never the one who owes it: the title decides then', () => {
  assert.equal(taskContactOf({ entity_id: 'a', title: 'Rhea builds the reporting', owner_name: 'Rhea' }, team).contact, null);
  assert.equal(taskContactOf({ entity_id: 'b', title: 'Send Kormakur the documentation', owner_email: 'bennet@example.com' }, team).contact?.id, 'k');
});

test('filed on a company: the title names the person', () => {
  assert.equal(taskContactOf({ entity_id: 'c9', title: 'Talk with Rhea about pricing', owner_name: 'Bennet' }, team).contact?.id, 'a');
});

test('a person the task names beats the record it is filed on', () => {
  assert.equal(taskContactOf({ entity_id: 'k', title: 'Send Rhea the deck', owner_name: 'Bennet Glinder' }, team).contact?.id, 'a');
});
