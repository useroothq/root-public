// The Meetings page on every plan (GET-1141). The API gates it on `tasks`, as the page's route does;
// only sending the meeting bot is Custom (meetingBot.mjs).
//
// Run: cd apps/api && node --test tests/meetingsPlan.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasFeature } from '../src/lib/plans.mjs';
import { meetingBotAllowed } from '../src/routes/api/meetingBot.mjs';

test('every plan reads its calls, the trial and the API plan too', () => {
  for (const plan of ['free', 'api', 'custom']) assert.equal(hasFeature(plan, 'tasks'), true, plan);
});

test('the bot is on every paid plan (GET-1164)', () => {
  assert.equal(meetingBotAllowed({ plan_id: 'api', status: 'active' }), true);
  assert.equal(meetingBotAllowed({ plan_id: 'free', status: 'active' }), false);
});
