// The meeting bot as an app (GET-1161, GET-1164): what Billing shows. Recorded hours come out of the
// plan's credits, 15 an hour; this month's hours and credits from the calls the bot recorded.
//
// Run: cd apps/api && node --test tests/meetingBotApp.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botPricing, botUsage } from '../src/routes/api/meetingBot.mjs';

test('one price per recorded hour, in credits', () => {
  assert.deepEqual(botPricing(), { credits_per_hour: 15 });
});

test('usage: only recorded calls since the month began, in hours, and the credits they took', () => {
  const since = '2026-11-01T00:00:00Z';
  const calls = [
    { status: 'done', start_at: '2026-11-02T10:00:00Z', duration_minutes: 45 },
    { status: 'done', start_at: '2026-11-03T10:00:00Z', duration_minutes: 75 },
    { status: 'transcribing', start_at: '2026-11-04T10:00:00Z', duration_minutes: 30 },
    { status: 'skipped', start_at: '2026-11-04T12:00:00Z', duration_minutes: 60 },
    { status: 'done', start_at: '2026-10-30T10:00:00Z', duration_minutes: 600 },
  ];
  const u = botUsage(calls, { since });
  assert.equal(u.calls, 3);
  assert.equal(u.hours, 2.5);
  // Rounded up per call: 45 min → 12, 75 → 19, 30 → 8.
  assert.equal(u.credits, 39);
});
