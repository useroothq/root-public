// One field, one record, its past calls (GET-1165): the newest call that says it, its words really
// in that call, typed to the field. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildFieldFillPrompt, parseFieldFillAnswer } from '../dist/services/aiFields.mjs';

const field = { key: 'budget', label: 'Budget', type: 'currency', options: [], description: 'The budget they said they have.' };
const calls = [
  { title: 'Pricing call', date: '2026-10-20', text: 'Mara Fenwick: The budget is now 55,000 dollars for the year.' },
  { title: 'Intro', date: '2026-09-01', text: 'Mara Fenwick: We have about 40,000 dollars.' },
];

test('the prompt lists the calls newest first, with the field and its instruction', () => {
  const { system, user } = buildFieldFillPrompt({ field, record: { object: 'company', name: 'Northwind' }, calls });
  assert.match(system, /Company "Northwind"/);
  assert.match(system, /How to fill it: The budget they said they have\./);
  assert.ok(user.indexOf('Call 1: Pricing call (2026-10-20)') < user.indexOf('Call 2: Intro'));
});

test('a value from a listed call with its words is kept, typed', () => {
  const a = parseFieldFillAnswer('{"value":"55,000","call":1,"quote":"The budget is now 55,000 dollars","reason":"Said on the pricing call."}', { field, calls });
  assert.deepEqual(a, { value: 55000, quote: 'The budget is now 55,000 dollars', call: 0, reason: 'Said on the pricing call.' });
});

test('words that are not in the named call are no evidence', () => {
  const a = parseFieldFillAnswer('{"value":40000,"call":1,"quote":"We have about 40,000 dollars"}', { field, calls });
  assert.equal(a.value, null);
  assert.match(a.reason, /not in the call/);
});

test('no answer, a bad call number, a value that does not fit: nothing', () => {
  assert.equal(parseFieldFillAnswer('{"value":null,"reason":"Never said."}', { field, calls }).reason, 'Never said.');
  assert.equal(parseFieldFillAnswer('{"value":5,"call":9,"quote":"budget"}', { field, calls }).value, null);
  assert.equal(parseFieldFillAnswer('{"value":"lots","call":1,"quote":"The budget is now"}', { field, calls }).value, null);
  assert.equal(parseFieldFillAnswer('not json', { field, calls }).value, null);
});
