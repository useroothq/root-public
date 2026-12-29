// A canceled plan's 7 more days, then Free (GET-1455, GET-1869). Nothing is ever blocked or deleted:
// an ended trial or plan drops to Free and keeps its data.
// Run: cd packages/core && node --test test/accessBlocked.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accessBlocked, blockedReason, inCancelGrace, dataDeletionAt, dataDeletionDue, onFreePlan } from '../src/services/trialGate.mjs';
import { resolvePlan } from '../src/planLevels.mjs';

const DAY = 86_400_000;
const ended = Date.parse('2026-12-01T00:00:00Z');
const canceled = { status: 'canceled', plan_id: 'team', stripe_subscription_id: 'sub_1', current_period_end: new Date(ended).toISOString() };

test('a canceled plan keeps working for 7 days after it ends, on its level', () => {
  assert.equal(inCancelGrace(canceled, ended + 6 * DAY), true);
  assert.equal(onFreePlan(canceled, ended + 6 * DAY), false);
  assert.equal(resolvePlan(canceled, ended + 6 * DAY).kind, 'level');
});

test('after the 7 days it is on Free, never blocked, and nothing is due for deletion', () => {
  assert.equal(onFreePlan(canceled, ended + 7 * DAY), true);
  assert.equal(accessBlocked(canceled, ended + 7 * DAY), false);
  assert.equal(blockedReason(canceled, ended + 7 * DAY), null);
  assert.equal(resolvePlan(canceled, ended + 7 * DAY).kind, 'free');
  assert.equal(dataDeletionAt(canceled, ended + 100 * DAY), null);
  assert.equal(dataDeletionDue(canceled, ended + 100 * DAY), false);
});

test('a trial runs 14 days, then the workspace is on Free with its data kept', () => {
  const trial = { status: 'trialing', trial_ends_at: new Date(ended).toISOString() };
  assert.equal(onFreePlan(trial, ended - 1), false);
  assert.equal(onFreePlan(trial, ended), true);
  assert.equal(accessBlocked(trial, ended + 30 * DAY), false);
  assert.equal(dataDeletionDue(trial, ended + 30 * DAY), false);
});

test('a paying, comped or past-due workspace is never on Free here; no row is Free', () => {
  const now = ended + 100 * DAY;
  assert.equal(onFreePlan({ status: 'active', plan_id: 'team', stripe_subscription_id: 's' }, now), false);
  assert.equal(onFreePlan({ status: 'canceled', is_comp: true }, now), false);
  assert.equal(onFreePlan({ status: 'past_due', plan_id: 'team', stripe_subscription_id: 's' }, now), false);
  assert.equal(onFreePlan(null, now), true);
  assert.equal(accessBlocked(null, now), false);
});
