/**
 * Pure unit tests for the billing layer — no DB required. One plan at levels since GET-1445.
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';


test('requireFeature: self-host has every feature, nothing answers cloud_only_feature (GET-1722)', async () => {
  process.env.SELF_HOSTED = 'true';
  try {
    const { requireFeature } = await import('../src/lib/access.mjs');
    const run = async (mw) => {
      let status = null, body = null, nexted = false;
      const res = { status(s) { status = s; return this; }, json(b) { body = b; return this; } };
      await mw({}, res, () => { nexted = true; });
      return { status, body, nexted };
    };
    // Every feature is open source: a self-hosted install passes every gate, the old Workspace layer included.
    for (const f of ['crmSync', 'triggers', 'automations', 'icpScoring', 'contextualization', 'inAppAgent', 'playground', 'tasks', 'skills', 'reports', 'slack']) {
      assert.equal((await run(requireFeature(f))).nexted, true, `${f} must pass on self-host`);
    }
  } finally {
    delete process.env.SELF_HOSTED;
  }
});

// Every workspace is on a level, the Team trial, or Free (GET-1445, GET-1869).
test('getPlanFromSubscription: nothing or dead is Free; a level is itself; custom is level 5', async () => {
  const { getPlanFromSubscription } = await import('../src/lib/plans.mjs');
  assert.equal(getPlanFromSubscription(null).id, 'free');
  assert.equal(getPlanFromSubscription({ plan_id: 'custom', status: 'canceled' }).id, 'free');
  assert.equal(getPlanFromSubscription({ plan_id: 'custom', status: 'past_due' }).id, 'level_5', 'liveness in grace is planIsLive\'s');
  assert.equal(getPlanFromSubscription({ plan_id: 'workspace', status: 'active' }).id, 'level_5');
  assert.equal(getPlanFromSubscription({ plan_id: 'level_3', status: 'active' }).id, 'level_3');
  assert.equal(getPlanFromSubscription({ plan_id: 'white_glove', status: 'active' }).id, 'white_glove');
});

test('the catalogue: Team on sale, Managed and Enterprise set up with us (GET-1869)', async () => {
  const { PLANS, PLAN_IDS, CREDIT_SIZES } = await import('../src/lib/plans.mjs');
  assert.deepEqual([...PLAN_IDS], ['free', 'level_1', 'team', 'level_2', 'level_3', 'level_4', 'level_5', 'white_glove', 'enterprise', 'trial']);
  assert.deepEqual(CREDIT_SIZES.map((s) => s.id), ['team']);
  assert.equal(PLANS.team.monthlyPriceUsd, 149);
  assert.equal(PLANS.free.monthlyPriceUsd, 0);
  assert.equal(PLANS.enterprise.monthlyPriceUsd, null, 'Enterprise is quoted');
  assert.equal(PLANS.level_1.memberLimit, null, 'unlimited teammates');
});

test('every plan carries the whole product', async () => {
  const { PLANS } = await import('../src/lib/plans.mjs');
  for (const p of Object.values(PLANS)) {
    for (const f of ['insights', 'automations', 'crmSync', 'webhooks', 'slack', 'slackReading', 'inAppAgent', 'skills']) {
      assert.equal(p.features[f], true, `${p.id} should have ${f}`);
    }
  }
});

test('normalizePlanId: every retired id still resolves to what it became', async () => {
  const { normalizePlanId } = await import('../src/lib/plans.mjs');
  for (const id of ['starter', 'pro', 'scale', 'api']) assert.equal(normalizePlanId(id), 'level_1', id);
  for (const id of ['growth', 'headless', 'workspace', 'custom']) assert.equal(normalizePlanId(id), 'level_5', id);
  assert.equal(normalizePlanId('enterprise'), 'enterprise');
  assert.equal(normalizePlanId('free'), 'free');
  assert.equal(normalizePlanId('team'), 'team');
  assert.equal(normalizePlanId('lifetime'), 'free', 'an id we never had is Free');
  assert.equal(normalizePlanId(undefined), 'free');
});

test('periodStartFor: uses a running Stripe period, else start of month', async () => {
  const { periodStartFor } = await import('../src/lib/plans.mjs');
  const now = new Date('2026-09-14T01:00:00.000Z');
  const stripeStart = '2026-09-03T00:00:00.000Z';
  assert.equal(
    periodStartFor({ current_period_start: stripeStart, current_period_end: '2026-10-03T00:00:00.000Z' }, now).toISOString(),
    stripeStart,
  );
  assert.equal(periodStartFor(null, now).toISOString(), '2026-09-01T00:00:00.000Z', 'free-plan fallback is the 1st');
});

test('periodStartFor: a frozen hand-assigned period rolls forward monthly on its anchor day', async () => {
  const { periodStartFor } = await import('../src/lib/plans.mjs');
  const now = new Date('2026-09-14T01:00:00.000Z');
  // Custom/comp: assigned 2026-04-19, no end, never renewed → this period began 2026-08-19.
  assert.equal(periodStartFor({ current_period_start: '2026-04-19T09:30:00.000Z', current_period_end: null }, now).toISOString(), '2026-08-19T09:30:00.000Z');
  // Expired end, anchor day already passed this month → this month's anchor day.
  assert.equal(periodStartFor({ current_period_start: '2026-07-10T00:00:00.000Z', current_period_end: '2026-08-10T00:00:00.000Z' }, now).toISOString(), '2026-09-10T00:00:00.000Z');
  // Short month clamps: anchored on the 31st, in March → Feb 28.
  assert.equal(periodStartFor({ current_period_start: '2026-01-31T00:00:00.000Z' }, new Date('2026-03-15T00:00:00.000Z')).toISOString(), '2026-02-28T00:00:00.000Z');
});

// Enrichment spends data credits now (GET-1446): the gate is requireDataCredits, tested in meters.test.mjs.

test('isSelfHosted reflects SELF_HOSTED env', async () => {
  const { isSelfHosted } = await import('../src/lib/plans.mjs');
  const { HAS_HOSTED } = await import('../src/lib/hosted.mjs');
  const prior = process.env.SELF_HOSTED;
  try {
    process.env.SELF_HOSTED = 'true';
    assert.equal(isSelfHosted(), true);
    process.env.SELF_HOSTED = 'false';
    // An open-source build (no src/hosted/) is self-hosted whatever the env says (GET-754).
    assert.equal(isSelfHosted(), !HAS_HOSTED);
  } finally {
    if (prior === undefined) delete process.env.SELF_HOSTED;
    else process.env.SELF_HOSTED = prior;
  }
});
