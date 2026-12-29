// GET-1838: an account's line on `find` says how many people work there when Root knows.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountLine, headcountWords } from '../src/server.js';

test('a headcount reads as people, a range as a range', () => {
  assert.equal(headcountWords(120), '120 people');
  assert.equal(headcountWords(1200), '1,200 people');
  assert.equal(headcountWords({ min: 100, max: 150 }), '100-150 people');
  assert.equal(headcountWords(null), null);
});

test('the account line carries the headcount next to the domain and stage', () => {
  const line = accountLine({ entity_id: 'co-1', name: 'Fernpoint', domain: 'fernpoint.example', stage: 'discovery', headcount: 120 });
  assert.equal(line, '• Fernpoint — fernpoint.example · discovery · 120 people  [co-1]');
  assert.doesNotMatch(accountLine({ entity_id: 'co-2', name: 'Harborline', headcount: null }), /people/);
});
