// What a sync filed and nobody read (GET-1087): the rows the worker reads and the api prices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filedMeetingId, filedMeetingRef, readRefsFrom, unreadFiledMeetings } from '../dist/index.js';

const UUID = '11111111-2222-3333-4444-555555555555';

test('a filed row names its meeting, whatever attendee it is', () => {
  assert.equal(filedMeetingRef({ source: 'fireflies', external_id: `ff_ABC_${UUID}` }), 'source://fireflies/ABC');
  assert.equal(filedMeetingRef({ source: 'fathom', external_id: `fathom_12_34_${UUID}` }), 'source://fathom/12_34');
  assert.equal(filedMeetingRef({ source: 'granola', external_id: `granola_not_x_${UUID}` }), 'source://granola/not_x');
  assert.equal(filedMeetingId({ source: 'google_calendar', external_id: `gcal_ABC_${UUID}` }), null);
});

test('a document a sync filed is not a read, and neither is a stamp it caused', () => {
  const read = readRefsFrom({
    stamps: ['r/stamped-only', 'r/false-stamp'],
    claims: [{ ref: 'r/fact' }, { ref: 'r/false-stamp', filed: 'true' }, { ref: 'r/unread', filed: 'true' }],
  });
  assert.deepEqual([...read].sort(), ['r/fact', 'r/stamped-only']);
});

test('a meeting with a real read is read even beside its filed document', () => {
  assert.ok(readRefsFrom({ stamps: [], claims: [{ ref: 'r', filed: 'true' }, { ref: 'r' }] }).has('r'));
});

test('three attendees are one meeting, and a read one drops out', () => {
  const row = (m, c) => ({ source: 'fireflies', external_id: `ff_${m}_${c}${UUID.slice(1)}` });
  const meetings = unreadFiledMeetings([row('A', '1'), row('A', '2'), row('A', '3'), row('B', '1')], new Set(['source://fireflies/B']));
  assert.deepEqual([...meetings.keys()], ['source://fireflies/A']);
  assert.equal(meetings.get('source://fireflies/A').length, 3);
});

test('a finished read is a read, whatever it found (GET-1174)', () => {
  assert.ok(readRefsFrom({ stamps: [], claims: [], done: ['r/friend-call'] }).has('r/friend-call'));
});

test('a live read cut short is found once it has settled; sync-filed, old, read or fresh calls are not', async () => {
  const { cutShortMeetings } = await import('../dist/index.js');
  const now = Date.parse('2026-11-06T18:00:00Z');
  const docs = [
    { ref: 'r/cut', filedAt: '2026-11-06T17:30:00Z' },
    { ref: 'r/fresh', filedAt: '2026-11-06T17:50:00Z' },
    { ref: 'r/synced', filedAt: '2026-11-06T17:30:00Z', filedUnread: 'true' },
    { ref: 'r/old', filedAt: '2026-11-05T12:00:00Z' },
    { ref: 'r/facts', filedAt: '2026-11-06T17:30:00Z' },
    { ref: 'r/done', filedAt: '2026-11-06T17:30:00Z' },
  ];
  const found = cutShortMeetings({ docs, facts: new Set(['r/facts']), done: new Set(['r/done']), now });
  assert.deepEqual([...found], ['r/cut']);
});
