// How far back history is read is the plan's (GET-1796): nobody picks it.
// Run: cd packages/core && node --test test/backfillWindow.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BACKFILL_DAYS, backfillDaysForPlanId, backfillDaysForSubscription } from '../src/backfillWindow.mjs';

const live = (plan_id, extra = {}) => ({ plan_id, status: 'active', stripe_subscription_id: 'sub_1', ...extra });

test('the window by plan: trial and Starter 90, Team and up 180, Managed and Enterprise 730', () => {
  assert.equal(backfillDaysForPlanId('trial'), 90);
  assert.equal(backfillDaysForPlanId('level_1'), 90);
  for (const id of ['level_2', 'level_3', 'level_4', 'level_5']) assert.equal(backfillDaysForPlanId(id), 180, id);
  assert.equal(backfillDaysForPlanId('white_glove'), 730);
  assert.equal(backfillDaysForPlanId('enterprise'), 730);
  assert.equal(backfillDaysForPlanId('nonsense'), 90, 'an unknown plan reads the default');
  assert.equal(backfillDaysForPlanId(null), 90);
  assert.ok(Object.isFrozen(BACKFILL_DAYS));
});

test('a subscription row resolves through its plan, old ids and comps included', () => {
  assert.equal(backfillDaysForSubscription(null), 90, 'no plan');
  assert.equal(backfillDaysForSubscription(live('level_1')), 90);
  assert.equal(backfillDaysForSubscription(live('level_2')), 180);
  assert.equal(backfillDaysForSubscription(live('white_glove')), 730);
  assert.equal(backfillDaysForSubscription(live('api')), 90, 'an old self-serve id is level 1');
  assert.equal(backfillDaysForSubscription({ plan_id: 'custom', status: 'active', is_comp: true }), 180, 'a comp is level 5');
  assert.equal(backfillDaysForSubscription({ plan_id: 'trial', status: 'trialing', trial_ends_at: '2099-01-01' }), 90);
  assert.equal(backfillDaysForSubscription(live('level_2', { status: 'incomplete_expired' })), 90, 'a dead plan reads the default');
});
