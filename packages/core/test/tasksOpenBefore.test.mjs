import test from 'node:test';
import assert from 'node:assert/strict';
import { tasksOpenBefore } from '../dist/db/meetingTaskClosure.js';

const row = (id, occurred_at, extra = {}) => ({ id, value: { title: `task ${id}`, status: 'open', occurred_at, source_id: 'source://wispr/a', ...extra } });

test('a call later the same day reads the tasks said that morning (GET-1317)', () => {
  const out = tasksOpenBefore([row('1', '2026-11-12T09:00:00Z')], '2026-11-12T15:00:00Z', 'source://wispr/b');
  assert.deepEqual(out.map(t => t.claimId), ['1']);
});

test('never the call the task was said on, nor another recording of it', () => {
  assert.equal(tasksOpenBefore([row('1', '2026-11-12T09:00:00Z')], '2026-11-12T15:00:00Z', 'source://wispr/a').length, 0);
  assert.equal(tasksOpenBefore([row('1', '2026-11-12T09:00:00Z', { source_id: 'source://granola/x' })], '2026-11-12T09:04:00Z', 'source://wispr/b').length, 0);
});

test('done, later and too-old tasks are left out', () => {
  const rows = [row('1', '2026-11-12T09:00:00Z', { status: 'done' }), row('2', '2026-11-13T09:00:00Z'), row('3', '2026-09-01T09:00:00Z')];
  assert.equal(tasksOpenBefore(rows, '2026-11-12T15:00:00Z', null).length, 0);
});
