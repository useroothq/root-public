// A canceled plan's 7 more days, the block after, and when data is due to be deleted (GET-1455).
// Run: cd packages/core && node --test test/accessBlocked.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessBlocked, blockedReason, inCancelGrace, dataDeletionAt, dataDeletionDue } from '../src/services/trialGate.mjs';
import { resolvePlan } from '../src/planLevels.mjs';

const DAY = 86_400_000;
const ended = Date.parse('2026-12-01T00:00:00Z');
const canceled = { status: 'canceled', plan_id: 'level_2', stripe_subscription_id: 'sub_1', current_period_end: new Date(ended).toISOString() };

test('a canceled plan keeps working for 7 days after it ends, on its level', () => {
  assert.equal(inCancelGrace(canceled, ended + 6 * DAY), true);
  assert.equal(accessBlocked(canceled, ended + 6 * DAY), false);
  assert.equal(resolvePlan(canceled, ended + 6 * DAY).kind, 'level');
});

test('after the 7 days it is blocked entirely and has no plan', () => {
  assert.equal(accessBlocked(canceled, ended + 7 * DAY), true);
  assert.equal(blockedReason(canceled, ended + 7 * DAY), 'plan_ended');
  assert.equal(resolvePlan(canceled, ended + 7 * DAY).kind, 'none');
});

test('its data is due 30 days after the block, not before', () => {
  assert.equal(dataDeletionAt(canceled, ended + 8 * DAY), new Date(ended + 37 * DAY).toISOString());
  assert.equal(dataDeletionDue(canceled, ended + 36 * DAY), false);
  assert.equal(dataDeletionDue(canceled, ended + 37 * DAY), true);
});

test('a lapsed trial is blocked the day it ends; its data is due 30 days later', () => {
  const trial = { status: 'trialing', trial_ends_at: new Date(ended).toISOString() };
  assert.equal(accessBlocked(trial, ended - 1), false);
  assert.equal(blockedReason(trial, ended), 'trial_ended');
  assert.equal(dataDeletionDue(trial, ended + 29 * DAY), false);
  assert.equal(dataDeletionDue(trial, ended + 30 * DAY), true);
});

test('a paying, comped or past-due workspace is never blocked here', () => {
  const now = ended + 100 * DAY;
  assert.equal(accessBlocked({ status: 'active', plan_id: 'level_1', stripe_subscription_id: 's' }, now), false);
  assert.equal(accessBlocked({ status: 'canceled', is_comp: true }, now), false);
  assert.equal(accessBlocked({ status: 'past_due', plan_id: 'level_1', stripe_subscription_id: 's' }, now), false);
  assert.equal(accessBlocked(null, now), false);
  assert.equal(dataDeletionDue({ status: 'active', plan_id: 'level_1' }, now), false);
});

test('a canceled row with no end date is blocked now, with no deletion date', () => {
  const row = { status: 'canceled', plan_id: 'level_1' };
  assert.equal(accessBlocked(row), true);
  assert.equal(dataDeletionAt(row), null);
});
