// A recording that arrives with nobody on it takes the guests of the calendar event in its slot
// (GET-1166). One event in the slot: used. Several: the one whose title or guests fit. Still more
// than one, or none: nothing is guessed.
//
// Run: node --test apps/worker/tests/calendarMatch.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickCalendarEvent, inSlot, guestsAsAttendees, calendarAttendeesFor } from '../src/utils/calendarMatch.mjs';
import { normalizeCalendarEvent } from '../src/utils/calendarEvent.mjs';

const ME = 'wren.lund@mail.example';
const ev = (id, summary, start, minutes, guests, extra = {}) => normalizeCalendarEvent({
  id, summary, start: { dateTime: start }, end: { dateTime: new Date(Date.parse(start) + minutes * 60_000).toISOString() },
  attendees: [{ email: ME, self: true, responseStatus: 'accepted' }, ...guests], ...extra,
});
const tove = { email: 'tove.sand@mail.example', displayName: 'Tove Sand', responseStatus: 'accepted' };
const tove2 = { email: 'tove.sand.alt@mail.example', responseStatus: 'accepted' };
const jo = { email: 'jo@fernpoint.example', displayName: 'Jo Lind', responseStatus: 'accepted' };

// The recording started 7 minutes after the 15:00 invite, with a title the model made up.
const rec = { start: '2026-10-29T20:07:01Z', end: '2026-10-29T20:41:58Z', title: 'Formation plan', names: [] };

test('the one invite in the slot gives the guests, the recorder left out', () => {
  const e = pickCalendarEvent([ev('a', 'Wren X Tove', '2026-10-29T20:00:00Z', 30, [tove, tove2])], rec);
  assert.equal(e?.id, 'a');
  assert.deepEqual(guestsAsAttendees(e), [{ name: 'Tove Sand', email: 'tove.sand@mail.example' }, { name: null, email: 'tove.sand.alt@mail.example' }]);
});

test('in the slot: starts within 20 minutes, or the two overlap', () => {
  assert.equal(inSlot({ start: '2026-10-29T19:50:00Z', end: null }, rec), true);
  assert.equal(inSlot({ start: '2026-10-29T19:00:00Z', end: '2026-10-29T20:30:00Z' }, rec), true, 'a long meeting that runs into the recording');
  assert.equal(inSlot({ start: '2026-10-29T18:00:00Z', end: '2026-10-29T19:00:00Z' }, rec), false);
  assert.equal(inSlot({ start: '2026-10-29T21:00:00Z', end: '2026-10-29T21:30:00Z' }, rec), false);
});

test('solo events, all-day events, cancelled and declined ones never count', () => {
  const solo = ev('gym', 'Gym', '2026-10-29T20:00:00Z', 60, []);
  const off = ev('x', 'Wren X Tove', '2026-10-29T20:00:00Z', 30, [tove], { status: 'cancelled' });
  const declined = normalizeCalendarEvent({ id: 'd', summary: 'Wren X Jo', start: { dateTime: '2026-10-29T20:00:00Z' },
    attendees: [{ email: ME, self: true, responseStatus: 'declined' }, jo] });
  assert.equal(pickCalendarEvent([solo, off, declined], rec), null);
});

test('two in the slot: the one whose title or guests fit; otherwise nothing is guessed', () => {
  const a = ev('a', 'Wren X Tove', '2026-10-29T20:00:00Z', 30, [tove]);
  const b = ev('b', 'Fernpoint pricing', '2026-10-29T20:00:00Z', 30, [jo]);
  assert.equal(pickCalendarEvent([a, b], { ...rec, names: ['Tove Sand'] })?.id, 'a', 'a guest named on the recording');
  assert.equal(pickCalendarEvent([a, b], { ...rec, title: 'Fernpoint pricing follow-up' })?.id, 'b', 'the title fits');
  assert.equal(pickCalendarEvent([a, b], rec), null, 'no way to tell: no guess');
});

test('the stored scan is read first, the live calendar only when it has nothing', async () => {
  const live = [ev('a', 'Wren X Tove', '2026-10-29T20:00:00Z', 30, [tove])];
  let liveRead = 0;
  const got = await calendarAttendeesFor(null, 'ws-1', { ...rec, ownerUserId: 'u-1' }, {
    loadMembers: async () => [{ userId: 'u-1', name: 'Wren Lund', emails: [ME, 'wren@other.example'] }],
    storedEvents: async () => [],
    liveEvents: async () => { liveRead++; return live; },
  });
  assert.equal(liveRead, 1);
  assert.equal(got.from, 'live');
  assert.deepEqual(got.attendees.map(a => a.email), ['tove.sand@mail.example']);

  const stored = [normalizeCalendarEvent({ id: 's', summary: 'Wren X Tove', start: { dateTime: '2026-10-29T20:00:00Z' }, attendees: [{ email: 'wren@other.example' }, { email: 'tove.sand@mail.example' }] })];
  const again = await calendarAttendeesFor(null, 'ws-1', { ...rec, ownerUserId: 'u-1' }, {
    loadMembers: async () => [{ userId: 'u-1', name: 'Wren Lund', emails: [ME, 'wren@other.example'] }],
    storedEvents: async () => stored, liveEvents: async () => { throw new Error('not read'); },
  });
  assert.equal(again.from, 'stored');
  assert.deepEqual(again.attendees.map(a => a.email), ['tove.sand@mail.example'], 'my other address is me, not a guest');
});

test('nothing in the slot: null', async () => {
  const got = await calendarAttendeesFor(null, 'ws-1', rec, { storedEvents: async () => [], liveEvents: async () => [] });
  assert.equal(got, null);
});
