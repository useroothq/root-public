// One plan at levels (GET-1445): the 7-day trial, plan resolution, and what a checkout buys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planIsLive, needsPlan, notLiveReason, planMayBackfill, trialState, getPlanFromSubscription,
  CREDIT_SIZES, sizeLabel, offeredSizes, sizeForPurchase, nextSizeAfter, recommendedSize, tierForPriceId, sizeForClient,
  planIdFromPriceId, TRIAL_CREDITS, TRIAL_DAYS, TRIAL_USAGE_USD, isSelfHosted, PLANS, PLAN_IDS, normalizePlanId, planName,
  hasFeature, automationLimit, canMakeArtifact, effectiveMemberLimit, effectiveWorkspaceLimit,
} from '../src/lib/plans.mjs';
import { newFreeSubscription } from '../src/lib/auth.mjs';
import { HAS_CLOUD } from '../src/lib/cloud.mjs';

const D = 86_400_000;
const trial = (ms) => ({ plan_id: 'trial', status: 'trialing', trial_ends_at: new Date(Date.now() + ms).toISOString() });
const LEVEL_ENVS = ['STRIPE_PRICE_LEVEL_1', 'STRIPE_PRICE_LEVEL_2', 'STRIPE_PRICE_LEVEL_3', 'STRIPE_PRICE_LEVEL_4', 'STRIPE_PRICE_LEVEL_5', 'STRIPE_PRICE_WHITE_GLOVE'];
const setEnvs = (on = LEVEL_ENVS) => { for (const e of LEVEL_ENVS) delete process.env[e]; for (const e of on) process.env[e] = `price_${e}`; };

test('every plan id: the levels, White Glove, Enterprise and the trial', () => {
  assert.deepEqual([...PLAN_IDS], ['level_1', 'level_2', 'level_3', 'level_4', 'level_5', 'white_glove', 'enterprise', 'trial']);
  assert.equal(PLANS.level_3.usageUsdPerMonth, 80);
  assert.equal(PLANS.level_3.creditsPerMonth, 8_000);
  assert.equal(PLANS.white_glove.creditsPerMonth, 50_000);
  assert.equal(PLANS.enterprise.metered, false);
  assert.equal(planName('level_4'), 'Level 4');
});

test('old plan ids resolve to levels: custom and comped teams are level 5, Free is no plan', () => {
  assert.equal(normalizePlanId('custom'), 'level_5');
  assert.equal(normalizePlanId('headless'), 'level_5');
  assert.equal(normalizePlanId('api'), 'level_1');
  assert.equal(normalizePlanId('free'), 'none');
  assert.equal(getPlanFromSubscription({ plan_id: 'custom', status: 'active' }).id, 'level_5');
  assert.equal(getPlanFromSubscription({ plan_id: 'api', status: 'active', is_comp: true }).id, 'level_5');
  assert.equal(getPlanFromSubscription({ plan_id: 'free', status: 'active' }).id, 'none');
  assert.equal(getPlanFromSubscription(null).id, 'none');
  assert.equal(getPlanFromSubscription({ plan_id: 'level_2', status: 'canceled' }).id, 'none');
});

test('no plan is not live and needs a plan; a level is live', () => {
  assert.equal(planIsLive({ plan_id: 'free', status: 'active' }), false);
  assert.equal(needsPlan({ plan_id: 'free', status: 'active' }), true);
  assert.equal(notLiveReason({ plan_id: 'free', status: 'active' }), 'no_plan');
  assert.equal(planIsLive({ plan_id: 'level_2', status: 'active', stripe_subscription_id: 's' }), true);
  assert.equal(planMayBackfill({ plan_id: 'level_2', status: 'active', stripe_subscription_id: 's' }), true);
  assert.equal(planIsLive({ plan_id: 'custom', status: 'active', is_comp: true }), true);
});

test('one plan has everything: no feature gate, unlimited teammates and workspaces, unlimited automations', () => {
  for (const id of [...PLAN_IDS, 'none']) {
    for (const f of ['inAppAgent', 'skills', 'slack', 'slackReading', 'revboxes', 'dashboards', 'automations', 'insights']) {
      assert.equal(hasFeature(id, f), true, `${id} ${f}`);
    }
  }
  for (const id of PLAN_IDS) {
    assert.equal(automationLimit(id), null, id);
    assert.equal(canMakeArtifact(id, 'call_score'), true, id);
    assert.equal(effectiveWorkspaceLimit(PLANS[id]), null, id);
  }
  assert.equal(effectiveMemberLimit(PLANS.level_1), null);
  assert.equal(automationLimit('none'), 0, 'no plan keeps nothing running');
});

test('a new signup is a 7-day trial with no Stripe subscription', () => {
  const now = new Date('2026-11-01T00:00:00Z');
  const row = newFreeSubscription('t1', { now, trial: true });
  assert.equal(row.plan_id, 'trial');
  assert.equal(row.status, 'trialing');
  assert.equal(row.trial_ends_at, '2026-11-08T00:00:00.000Z');
  assert.equal(row.current_period_end, row.trial_ends_at, 'the allowance is one period, the trial');
  assert.equal(row.stripe_subscription_id, undefined);
  assert.deepEqual([TRIAL_DAYS, TRIAL_USAGE_USD, TRIAL_CREDITS], [7, 10, 1_000]);
});

test('where nothing can be paid, a new team is on Enterprise, never metered', () => {
  const row = newFreeSubscription('t1', { trial: false });
  assert.equal(row.plan_id, 'enterprise');
  assert.equal(row.status, 'active');
  assert.equal(getPlanFromSubscription(row).metered, false);
});

test('a running trial is live, 1,000 credits, a hard cap, and no history', () => {
  const s = trial(3 * D);
  assert.equal(planIsLive(s), true);
  assert.equal(needsPlan(s), false);
  assert.equal(planMayBackfill(s), false);
  const plan = getPlanFromSubscription(s);
  assert.equal(plan.id, 'trial');
  assert.equal(plan.creditsPerMonth, TRIAL_CREDITS);
  assert.equal(plan.usageUsdPerMonth, 10);
  assert.equal(plan.metered, true);
  assert.deepEqual({ ...trialState(s), endsAt: null }, { endsAt: null, daysLeft: 3, ended: false });
  // An older trial row written as 'api' is the same trial.
  assert.equal(getPlanFromSubscription({ ...s, plan_id: 'api' }).id, 'trial');
});

test('an ended trial stops, and says so', () => {
  const s = trial(-1000);
  assert.equal(planIsLive(s), false);
  assert.equal(needsPlan(s), true);
  assert.equal(notLiveReason(s), 'trial_ended');
  assert.equal(trialState(s).ended, true);
  assert.equal(trialState(s).daysLeft, 0);
});

test('a Stripe trial on a level is that level, and Stripe ends it', () => {
  const stripeTrial = { plan_id: 'level_1', status: 'trialing', trial_ends_at: new Date(Date.now() - D).toISOString(), stripe_subscription_id: 'sub_1' };
  assert.equal(planIsLive(stripeTrial), true);
  assert.equal(needsPlan(stripeTrial), false);
  assert.equal(planMayBackfill(stripeTrial), true);
  assert.equal(trialState(stripeTrial), null);
  assert.equal(getPlanFromSubscription(stripeTrial).id, 'level_1');
});

test('a checkout buys a level priced from its own env var; prices never reach the client', () => {
  assert.deepEqual(CREDIT_SIZES.map((s) => [s.id, s.credits, s.priceEnv]), [
    ['level_1', 3_000, 'STRIPE_PRICE_LEVEL_1'], ['level_2', 4_000, 'STRIPE_PRICE_LEVEL_2'], ['level_3', 8_000, 'STRIPE_PRICE_LEVEL_3'],
    ['level_4', 16_000, 'STRIPE_PRICE_LEVEL_4'], ['level_5', 32_000, 'STRIPE_PRICE_LEVEL_5'],
  ]);
  assert.equal(sizeLabel(CREDIT_SIZES[1]), 'Level 2');
  setEnvs([]);
  assert.deepEqual(offeredSizes(), []);
  assert.equal(sizeForPurchase(undefined), null);
  setEnvs(['STRIPE_PRICE_LEVEL_1', 'STRIPE_PRICE_LEVEL_3', 'STRIPE_PRICE_WHITE_GLOVE']);
  assert.deepEqual(offeredSizes().map((s) => s.id), ['level_1', 'level_3'], 'White Glove is set up with us, not bought');
  assert.equal(sizeForPurchase(undefined).id, 'level_1', 'nothing named buys level 1');
  assert.equal(sizeForPurchase('level_3').id, 'level_3');
  assert.equal(sizeForPurchase(8000).id, 'level_3', 'an older app names it by credits');
  assert.equal(sizeForPurchase('level_2'), null, 'not configured is not offered');
  assert.equal(nextSizeAfter('level_1').id, 'level_3', 'skips a level that is not on sale');
  assert.equal(nextSizeAfter('level_3'), null, 'past the top on sale is a conversation');
  assert.equal(recommendedSize(1000), 3000);
  assert.equal(recommendedSize(5000), 8000);
  assert.equal(recommendedSize(9000), 'custom');
  assert.equal(planIdFromPriceId('price_STRIPE_PRICE_LEVEL_3'), 'level_3');
  assert.equal(planIdFromPriceId('price_STRIPE_PRICE_WHITE_GLOVE'), 'white_glove');
  assert.equal(planIdFromPriceId('price_unknown'), null);
  assert.equal(tierForPriceId('price_STRIPE_PRICE_LEVEL_1').id, 'level_1');
  for (const s of CREDIT_SIZES) assert.equal('priceUsd' in sizeForClient(s), false, `${s.id}: no price to the client`);
  setEnvs([]);
});

// One workspace, `n` reads: enough of a database for the meter.
function meterDb(n) {
  const obs = Array.from({ length: n }, (_, i) => ({ source: 'gmail', observed_at: new Date(Date.now() - i * 1000).toISOString(), value: {} }));
  const tables = { workspaces: [{ id: 'ws', team_id: 't' }], observations: obs, llm_usage: [], contact_enrichment_jobs: [] };
  return {
    from(name) {
      const q = {
        select() { return q; }, eq() { return q; }, in() { return q; }, not() { return q; }, gte() { return q; }, lt() { return q; }, order() { return q; },
        range(a) { return Promise.resolve({ data: a === 0 ? (tables[name] ?? []) : [], error: null }); },
        maybeSingle() { return Promise.resolve({ data: name === 'subscriptions' ? q.sub : tables[name]?.[0] ?? null, error: null }); },
        then(res) { return Promise.resolve({ data: tables[name] ?? [], error: null }).then(res); },
      };
      return q;
    },
  };
}

// What a trial, a level and Enterprise may spend is the meters' now (GET-1446): tests/meters.test.mjs.

test('the trial has one answer: core, billing, the CLI gate and the sync gate all agree', async () => {
  const { trialHasLapsed } = await import('@useroothq/core');
  const { planIsLive, trialHasEnded, isNoCardTrial } = await import('../src/lib/plans.mjs');
  const { ownBackfillRefusal } = await import('../src/lib/ownBackfill.mjs');
  const now = Date.parse('2026-11-10T12:00:00Z');
  const trial = (over) => ({ plan_id: 'trial', status: 'trialing', ...over });
  const cases = [
    ['running', trial({ trial_ends_at: '2026-11-14T00:00:00Z' }), false],
    ['ended', trial({ trial_ends_at: '2026-11-09T00:00:00Z' }), true],
    ['ends this instant', trial({ trial_ends_at: '2026-11-10T12:00:00Z' }), true],
    ['unreadable date', trial({ trial_ends_at: 'soon' }), true],
    ['Stripe bills it', trial({ trial_ends_at: '2026-11-09T00:00:00Z', stripe_subscription_id: 'sub_1' }), false],
    ['comped', trial({ trial_ends_at: '2026-11-09T00:00:00Z', is_comp: true }), false],
    ['no end date', trial({}), false],
    ['Free', { plan_id: 'free', status: 'active' }, false],
  ];
  for (const [name, sub, lapsed] of cases) {
    assert.equal(trialHasLapsed(sub, now), lapsed, `core: ${name}`);
    assert.equal(trialHasEnded(sub, now), lapsed, `billing: ${name}`);
    assert.equal(ownBackfillRefusal(sub, now) === 'trial_ended', lapsed, `cli: ${name}`);
    if (lapsed) assert.equal(planIsLive(sub, now), false, `live: ${name}`);
  }
  assert.equal(isNoCardTrial(trial({ trial_ends_at: '2026-11-14T00:00:00Z' })), true);
});

test('a running trial may run root backfill, though not a hosted read', async () => {
  const { planMayBackfill } = await import('../src/lib/plans.mjs');
  const { ownBackfillRefusal } = await import('../src/lib/ownBackfill.mjs');
  const live = { plan_id: 'trial', status: 'trialing', trial_ends_at: new Date(Date.now() + 86_400_000).toISOString() };
  assert.equal(planMayBackfill(live), false);
  assert.equal(ownBackfillRefusal(live), null);
});

test('a lapsed trial answers every key call with a 402 that says subscribe; usage and everyone else pass', async () => {
  const { trialEndedGate } = await import('../src/lib/trialEndedGate.mjs');
  const past = { team_id: 't', plan_id: 'trial', status: 'trialing', trial_ends_at: '2020-01-01T00:00:00Z' };
  const run = async ({ sub = past, path = '/v2/accounts', selfHosted = false }) => {
    let nexted = false, sent = null;
    const res = { status(c) { sent = { c }; return this; }, json(b) { sent.b = b; return this; } };
    await trialEndedGate({ workspaceId: 'w', baseUrl: path, path: '/' }, res, () => { nexted = true; }, { subscription: async () => sub, selfHosted });
    return { nexted, sent };
  };
  const stopped = await run({});
  assert.equal(stopped.nexted, false);
  assert.equal(stopped.sent.c, 402);
  assert.equal(stopped.sent.b.error, 'subscribe_required');
  assert.equal(stopped.sent.b.reason, 'trial_ended');
  assert.match(stopped.sent.b.message, /subscribe/i);
  assert.match(stopped.sent.b.message, /kept/i);
  assert.ok(stopped.sent.b.subscribe_url);
  assert.equal((await run({ path: '/v2/usage' })).nexted, true, 'billing stays readable');
  assert.equal((await run({ sub: { ...past, stripe_subscription_id: 's', status: 'active' } })).nexted, true, 'paid');
  assert.equal((await run({ sub: { plan_id: 'free', status: 'active' } })).nexted, true, 'Free');
  assert.equal((await run({ selfHosted: true })).nexted, true, 'self-host');
  const broken = await trialEndedGate({ workspaceId: 'w', baseUrl: '/v2/x' }, {}, () => 'went on', { subscription: async () => { throw new Error('down'); }, selfHosted: false });
  assert.equal(broken, 'went on', 'fails open');
});

test('a canceled plan works 7 more days, then every key call is a 402 that says the plan ended (GET-1455)', async () => {
  const { trialEndedGate } = await import('../src/lib/trialEndedGate.mjs');
  const { planIsLive } = await import('../src/lib/plans.mjs');
  const DAY = 86_400_000;
  const canceled = (daysAgo) => ({ team_id: 't', plan_id: 'level_2', status: 'canceled', stripe_subscription_id: 's', current_period_end: new Date(Date.now() - daysAgo * DAY).toISOString() });
  const run = async (sub) => {
    let nexted = false, sent = null;
    const res = { status(c) { sent = { c }; return this; }, json(b) { sent.b = b; return this; } };
    await trialEndedGate({ workspaceId: 'w', baseUrl: '/v2/accounts', path: '/' }, res, () => { nexted = true; }, { subscription: async () => sub, selfHosted: false });
    return { nexted, sent };
  };
  assert.equal((await run(canceled(3))).nexted, true, 'inside the 7 days');
  assert.equal(planIsLive(canceled(3)), true);
  const stopped = await run(canceled(8));
  assert.equal(stopped.sent.c, 402);
  assert.equal(stopped.sent.b.reason, 'plan_ended');
  assert.ok(stopped.sent.b.delete_after);
  assert.equal(planIsLive(canceled(8)), false);
});
