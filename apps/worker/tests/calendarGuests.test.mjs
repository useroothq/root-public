// The calendar invite names who was on a recorded call when the notes do not (GET-1174). Invented names.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guestsOfSameMeeting } from '../src/utils/calendarGuests.mjs';

const ev = (id, start, summary, attendees) => ({ id, summary, start: { dateTime: start }, end: { dateTime: start }, attendees });
const me = { email: 'rav@ourco.example', self: true };
const own = new Set(['rav@ourco.example']);

test('the invite at the same time names the guest the notes gave as an address only', () => {
  const events = [ev('a', '2026-07-02T16:00:00Z', 'Rav x Tamsin', [me, { email: 'tv0100@mail.example', displayName: 'Tamsin Vale' }])];
  const g = guestsOfSameMeeting(events, { startIso: '2026-07-02T16:03:00Z', title: 'Meeting notes — Call', attendeeEmails: ['tv0100@mail.example', 'rav@ourco.example'], ownEmails: own });
  assert.deepEqual(g, [{ email: 'tv0100@mail.example', name: 'Tamsin Vale' }]);
});

test('notes with no addresses: the invite counts when its title or a speaker says it is this call', () => {
  const events = [ev('a', '2026-07-02T16:00:00Z', 'Tamsin / Rav intro', [me, { email: 'tamsin@vale.example', displayName: 'Tamsin Vale' }])];
  assert.equal(guestsOfSameMeeting(events, { startIso: '2026-07-02T16:00:00Z', title: 'Intro with Tamsin', ownEmails: own }).length, 1);
  assert.equal(guestsOfSameMeeting(events, { startIso: '2026-07-02T16:00:00Z', title: 'Call', speakerNames: ['Tamsin Vale'], ownEmails: own }).length, 1);
  assert.equal(guestsOfSameMeeting(events, { startIso: '2026-07-02T16:00:00Z', title: 'Weekly review', ownEmails: own }).length, 0);
});

test('never a guess: too far apart, or two invites that fit the same', () => {
  const far = [ev('a', '2026-07-02T17:00:00Z', 'Tamsin intro', [me, { email: 'tamsin@vale.example' }])];
  assert.equal(guestsOfSameMeeting(far, { startIso: '2026-07-02T16:00:00Z', title: 'Tamsin intro', ownEmails: own }).length, 0);
  const two = [
    ev('a', '2026-07-02T16:00:00Z', 'Tamsin intro', [me, { email: 'tamsin@vale.example' }]),
    ev('b', '2026-07-02T16:00:00Z', 'Tamsin intro', [me, { email: 'orrin@pike.example' }]),
  ];
  assert.equal(guestsOfSameMeeting(two, { startIso: '2026-07-02T16:00:00Z', title: 'Tamsin intro', ownEmails: own }).length, 0);
});
