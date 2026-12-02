// One person on two personal mailboxes is one record, whatever filed them twice (GET-1087).
//
// Run: node --test apps/worker/tests/personalTwins.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { personalTwins } from '../src/services/personalTwins.mjs';

const p = (id, first, last, created_at, emails) => ({ id, first_name: first, last_name: last, created_at, emails });

test('two records of one name on personal mailboxes merge into the oldest', () => {
  assert.deepEqual(personalTwins([
    p('b', 'Tove', 'Sand', '2026-11-03', ['tove.s@gmail.com']),
    p('a', 'Tove', 'Sand', '2026-11-02', ['tovesand@gmail.com']),
    p('c', 'Ada', 'Reyes', '2026-11-01', ['ada@gmail.com']),
  ]), [['a', 'b']]);
});

test('a work address, a missing address, or a first name alone leaves them for a person', () => {
  assert.deepEqual(personalTwins([p('a', 'Tove', 'Sand', '1', ['t@gmail.com']), p('b', 'Tove', 'Sand', '2', ['tove@fernpoint.example'])]), []);
  assert.deepEqual(personalTwins([p('a', 'Tove', 'Sand', '1', ['t@gmail.com']), p('b', 'Tove', 'Sand', '2', [])]), []);
  assert.deepEqual(personalTwins([p('a', 'Tove', null, '1', ['t@gmail.com']), p('b', 'Tove', null, '2', ['u@gmail.com'])]), []);
});
