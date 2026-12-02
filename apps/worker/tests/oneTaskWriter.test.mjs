// GET-1268: one call, one set of tasks, each carrying the call's ref.
//
// Run: node --test apps/worker/tests/oneTaskWriter.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { meetingTaskRef, scorerFilesTasks, fileMeetingCommitments } from '../src/signals/callScore.mjs';

test("a call's tasks carry source://<tool>/<id>, so the Inbox knows the tool", () => {
  assert.equal(meetingTaskRef('wispr', 'abc-1'), 'source://wispr/abc-1');
  assert.equal(meetingTaskRef('fireflies', 42), 'source://fireflies/42');
  assert.equal(meetingTaskRef(null, 'x'), null);
  assert.equal(meetingTaskRef('wispr', null), null);
});

test('while engine v2 reads calls, the call scorer files no tasks; without it, it still does', () => {
  assert.equal(scorerFilesTasks(true), false);
  assert.equal(scorerFilesTasks(false), true);
});

test('fileMeetingCommitments writes nothing when v2 is live, and touches no database', async () => {
  const supabase = new Proxy({}, { get() { throw new Error('no database call expected'); } });
  const filed = await fileMeetingCommitments(
    { supabase, workspaceId: 'ws', meetingId: 'm1', source: 'wispr', at: new Date().toISOString(), v2Live: true },
    [{ text: 'Send the brief', quote: "I'll send you the brief", owner: 'us' }],
  );
  assert.equal(filed, 0);
});
