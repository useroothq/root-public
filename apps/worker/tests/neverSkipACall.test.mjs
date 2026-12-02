// We never skip a call (GET-1166). A calendar invite with a teammate on it is logged like any other
// meeting, marked as a teammate meeting; the calendar owner is the one person never logged as a guest;
// an event with nobody else on it (the gym) is still not a meeting.
//
// Run: node --test apps/worker/tests/neverSkipACall.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ENCRYPTION_KEY = 'd'.repeat(64);
const { fakeDb } = await import('./fakeDb.mjs');
const { eventGuests, normalizeCalendarEvent } = await import('../src/utils/calendarEvent.mjs');
const { recordCalendarEvent } = await import('../src/services/calendarSync.mjs');

const WS = 'ws-1';
const OWNER = 'u-owner';
const conn = { id: 'conn-1', workspace_id: WS, owner_user_id: OWNER };
const at = new Date(Date.now() - 3 * 3600_000).toISOString();

const event = (attendees, extra = {}) => ({
  id: 'ev-1', status: 'confirmed', summary: 'Tove x Wren', start: { dateTime: at },
  end: { dateTime: new Date(Date.parse(at) + 1800_000).toISOString() },
  organizer: { email: 'wren.owner@mail.example' }, attendees, ...extra,
});

const ctxFor = (over = {}) => ({
  internal: new Set(['wren.owner@mail.example']), internalDomains: new Set(), ownAddresses: new Set(['wren.owner@mail.example', 'wren@other.example']),
  internalEntityIds: new Set(['c-mate', 'c-me']), ownEntityIds: new Set(['c-me']), teammateIds: new Set(), noCrm: false, ownEmail: 'wren.owner@mail.example', ...over,
});

const seed = () => fakeDb({
  contacts: [
    { id: 'c-mate', workspace_id: WS, first_name: 'Tove', last_name: 'Sand', email: 'tove.sand@mail.example' },
    { id: 'c-me', workspace_id: WS, first_name: 'Wren', last_name: 'Lund', email: 'wren@other.example' },
  ],
  entity_identifiers: [
    { workspace_id: WS, entity_id: 'c-mate', kind: 'email', value: 'tove.sand@mail.example', status: 'active' },
    { workspace_id: WS, entity_id: 'c-me', kind: 'email', value: 'wren.lund@third.example', status: 'active' },
  ],
  entities: [{ id: 'c-mate', workspace_id: WS, type: 'person', status: 'active' }, { id: 'c-me', workspace_id: WS, type: 'person', status: 'active' }],
  observations: [],
});

test('the guests of an event: everyone but the owner, under any of their addresses, and machines', () => {
  const e = normalizeCalendarEvent(event([
    { email: 'wren.owner@mail.example', self: true, responseStatus: 'accepted' },
    { email: 'wren@other.example', responseStatus: 'accepted' },
    { email: 'tove.sand@mail.example', responseStatus: 'accepted' },
    { email: 'noreply@zoom.us' },
  ]));
  const guests = eventGuests(e, { ownAddresses: new Set(['wren@other.example']), ownEmail: 'wren.owner@mail.example' });
  assert.deepEqual(guests.map(g => g.email), ['tove.sand@mail.example'], 'a teammate is a guest; my other address is not');
  assert.ok(e.end, 'the end of the event is kept');
});

test('a meeting with only a teammate on it is logged, as a teammate meeting', async () => {
  const db = seed();
  const out = await recordCalendarEvent(db, conn, event([
    { email: 'wren.owner@mail.example', self: true, organizer: true, responseStatus: 'accepted' },
    { email: 'tove.sand@mail.example', responseStatus: 'accepted' },
  ]), ctxFor());
  assert.equal(out.skipped.internal, undefined, 'nothing is skipped as internal');
  assert.equal(out.skipped.no_guests, undefined);
  assert.equal(out.matched, 1);
  const logged = db.tables.observations.filter(o => o.entity_id === 'c-mate' && String(o.property).startsWith('interaction.meeting'));
  assert.equal(logged.length, 1, 'the teammate meeting is on the timeline');
  assert.equal(logged[0].raw?.relationship, 'teammate');
});

test('the owner\'s own record is never logged as a guest', async () => {
  const db = seed();
  const out = await recordCalendarEvent(db, conn, event([
    { email: 'wren.owner@mail.example', self: true, responseStatus: 'accepted' },
    { email: 'wren.lund@third.example', responseStatus: 'accepted' },
  ]), ctxFor());
  assert.equal(out.skipped.self, 1);
  assert.equal(db.tables.observations.filter(o => o.entity_id === 'c-me').length, 0);
});

test('an event with nobody else on it is not a meeting', async () => {
  const db = seed();
  const out = await recordCalendarEvent(db, conn, event([{ email: 'wren.owner@mail.example', self: true, responseStatus: 'accepted' }], { organizer: { email: 'wren.owner@mail.example', self: true } }), ctxFor());
  assert.equal(out.skipped.no_guests, 1);
  assert.equal(out.logged, 0);
});
