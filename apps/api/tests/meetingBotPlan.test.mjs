// The meeting bot is Custom only (GET-1099): the API holds that, not just the nav.
//
// Run: cd apps/api && node --test tests/meetingBotPlan.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { botPlanAllowed } from '@useroothq/core/features';
import { meetingBotAllowed, guarded } from '../src/routes/api/meetingBot.mjs';

const sub = (plan_id, status = 'active') => ({ plan_id, status });

test('a live Custom plan may use it', () => {
  assert.equal(meetingBotAllowed(sub('custom')), true);
});

test('every paid plan may (GET-1164); Free and the no-card trial may not', () => {
  assert.equal(meetingBotAllowed(sub('api')), true);
  assert.equal(meetingBotAllowed(sub('free')), false);
  const trial = { plan_id: 'api', status: 'trialing', trial_ends_at: new Date(Date.now() + 5 * 86_400_000).toISOString() };
  assert.equal(meetingBotAllowed(trial), false);
});

test('a lapsed Custom plan may not', () => {
  assert.equal(meetingBotAllowed(sub('custom', 'canceled')), false);
});

test('no subscription may not', () => {
  assert.equal(meetingBotAllowed(null), false);
});

test('an operator may, on any plan', () => {
  assert.equal(meetingBotAllowed(sub('free'), { operator: true }), true);
});

test('the worker and the API apply the same rule', () => {
  const now = Date.now();
  const cases = [
    null, sub('free'), sub('api'), sub('api', 'canceled'), { plan_id: 'api', status: 'trialing', trial_ends_at: new Date(now + 86_400_000).toISOString() }, sub('custom'), sub('custom', 'canceled'), sub('custom', 'trialing'), sub('enterprise'),
    { plan_id: 'custom', status: 'canceled', is_comp: true },
    { plan_id: 'custom', status: 'incomplete', is_comp: true },
    { plan_id: 'custom', status: 'past_due', past_due_since: new Date(now - 86_400_000).toISOString() },
    { plan_id: 'custom', status: 'past_due', past_due_since: new Date(now - 9 * 86_400_000).toISOString() },
  ];
  for (const c of cases) assert.equal(botPlanAllowed(c, { now }), meetingBotAllowed(c), JSON.stringify(c));
});

test('15: a handler that throws answers 503 instead of hanging', async () => {
  const res = { code: 200, headersSent: false, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await guarded(async () => { throw new Error('db down'); })({}, res, () => {});
  assert.equal(res.code, 503);
  assert.deepEqual(res.body, { error: 'meeting_bot_unavailable' });
});
