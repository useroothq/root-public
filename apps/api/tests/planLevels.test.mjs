// Free, the 14-day Team trial and Team (GET-1445, GET-1869): plan resolution, the Team gate, and what a checkout buys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  planIsLive, notLiveReason, planMayBackfill, getPlanFromSubscription,
  CREDIT_SIZES, offeredSizes, sizeForPurchase, recommendedSize, sizeForClient,
  planIdFromPriceId, TRIAL_DAYS, isSelfHosted, PLANS, PLAN_IDS, normalizePlanId, planName,
  hasFeature, automationLimit, canMakeArtifact, effectiveWorkspaceLimit,
} from '../src/lib/plans.mjs';
import { newFreeSubscription } from '../src/lib/auth.mjs';
import { HAS_HOSTED } from '../src/lib/hosted.mjs';

const D = 86_400_000;
const trial = (ms) => ({ plan_id: 'trial', status: 'trialing', trial_ends_at: new Date(Date.now() + ms).toISOString() });
const LEVEL_ENVS = ['STRIPE_PRICE_TEAM', 'STRIPE_PRICE_LEVEL_1', 'STRIPE_PRICE_LEVEL_2', 'STRIPE_PRICE_LEVEL_3', 'STRIPE_PRICE_LEVEL_4', 'STRIPE_PRICE_LEVEL_5', 'STRIPE_PRICE_WHITE_GLOVE'];
const setEnvs = (on = LEVEL_ENVS) => { for (const e of LEVEL_ENVS) delete process.env[e]; for (const e of on) process.env[e] = `price_${e}`; };

test('every plan id: Free, the levels, White Glove, Enterprise and the trial', () => {
  assert.deepEqual([...PLAN_IDS], ['free', 'level_1', 'team', 'level_2', 'level_3', 'level_4', 'level_5', 'white_glove', 'enterprise', 'trial']);
  assert.equal(planName('team'), 'Team');
  assert.equal(planName('free'), 'Free');
  assert.equal(PLANS.level_3.usageUsdPerMonth, 80);
  assert.equal(PLANS.level_3.creditsPerMonth, 8_000);
  assert.equal(PLANS.white_glove.creditsPerMonth, 50_000);
  assert.equal(PLANS.enterprise.metered, false);
  assert.equal(planName('level_4'), 'Level 4');
});

test('old plan ids resolve to levels: custom and comped teams are level 5; nothing or dead is Free', () => {
  assert.equal(normalizePlanId('custom'), 'level_5');
  assert.equal(normalizePlanId('headless'), 'level_5');
  assert.equal(normalizePlanId('api'), 'level_1');
  assert.equal(normalizePlanId('free'), 'free');
  assert.equal(getPlanFromSubscription({ plan_id: 'custom', status: 'active' }).id, 'level_5');
  assert.equal(getPlanFromSubscription({ plan_id: 'api', status: 'active', is_comp: true }).id, 'level_5');
  assert.equal(getPlanFromSubscription({ plan_id: 'free', status: 'active' }).id, 'free');
  assert.equal(getPlanFromSubscription(null).id, 'free');
  assert.equal(getPlanFromSubscription({ plan_id: 'level_2', status: 'canceled' }).id, 'free');
});

test('Free is not live; a level is live', () => {
  assert.equal(planIsLive({ plan_id: 'free', status: 'active' }), false);
  assert.equal(notLiveReason({ plan_id: 'free', status: 'active' }), 'free');
  assert.equal(planIsLive({ plan_id: 'team', status: 'active', stripe_subscription_id: 's' }), true);
  assert.equal(planIsLive({ plan_id: 'level_2', status: 'active', stripe_subscription_id: 's' }), true);
  assert.equal(planMayBackfill({ plan_id: 'level_2', status: 'active', stripe_subscription_id: 's' }), true);
  assert.equal(planIsLive({ plan_id: 'custom', status: 'active', is_comp: true }), true);
});

test('the old feature flags stay on everywhere (the Team gate is planIncludes); unlimited teammates and workspaces', () => {
  for (const id of PLAN_IDS) {
    for (const f of ['inAppAgent', 'skills', 'slack', 'slackReading', 'dashboards', 'automations', 'insights']) {
      assert.equal(hasFeature(id, f), true, `${id} ${f}`);
    }
  }
  for (const id of PLAN_IDS.filter((p) => p !== 'free')) {
    assert.equal(automationLimit(id), null, id);
    assert.equal(canMakeArtifact(id, 'call_score'), true, id);
    assert.equal(effectiveWorkspaceLimit(PLANS[id]), null, id);
  }
  assert.equal(automationLimit('free'), 0, 'Free keeps nothing running');
});

test('a new signup is a 14-day Team trial with no Stripe subscription', () => {
  const now = new Date('2026-11-01T00:00:00Z');
  const row = newFreeSubscription('t1', { now, trial: true });
  assert.equal(row.plan_id, 'trial');
  assert.equal(row.status, 'trialing');
  assert.equal(row.trial_ends_at, '2026-11-15T00:00:00.000Z');
  assert.equal(row.current_period_end, row.trial_ends_at, 'the allowance is one period, the trial');
  assert.equal(row.stripe_subscription_id, undefined);
  assert.equal(TRIAL_DAYS, 14);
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
  assert.equal(planMayBackfill(s), false);
  const plan = getPlanFromSubscription(s);
  assert.equal(plan.id, 'trial');
  assert.equal(plan.creditsPerMonth, 1_000);
  assert.equal(plan.usageUsdPerMonth, 10);
  assert.equal(plan.metered, true);
  // An older trial row written as 'api' is the same trial.
  assert.equal(getPlanFromSubscription({ ...s, plan_id: 'api' }).id, 'trial');
});

test('an ended trial is on Free, and says its trial ended', () => {
  const s = trial(-1000);
  assert.equal(planIsLive(s), false);
  assert.equal(notLiveReason(s), 'trial_ended');
  assert.equal(getPlanFromSubscription(s).id, 'free');
});

test('a Stripe trial on a level is that level, and Stripe ends it', () => {
  const stripeTrial = { plan_id: 'level_1', status: 'trialing', trial_ends_at: new Date(Date.now() - D).toISOString(), stripe_subscription_id: 'sub_1' };
  assert.equal(planIsLive(stripeTrial), true);
  assert.equal(planMayBackfill(stripeTrial), true);
  assert.equal(getPlanFromSubscription(stripeTrial).id, 'level_1');
});

test('a checkout buys a level priced from its own env var; prices never reach the client', () => {
  assert.deepEqual(CREDIT_SIZES.map((s) => [s.id, s.credits, s.priceEnv]), [
    // Team ($149) only (GET-1869). The older levels keep their prices for whoever is on them.
    ['team', 4_000, 'STRIPE_PRICE_TEAM'],
  ]);
  setEnvs([]);
  assert.deepEqual(offeredSizes(), []);
  assert.equal(sizeForPurchase(undefined), null);
  setEnvs(['STRIPE_PRICE_LEVEL_1', 'STRIPE_PRICE_LEVEL_2', 'STRIPE_PRICE_WHITE_GLOVE']);
  assert.deepEqual(offeredSizes(), [], 'no Team price here: nothing is sold, the old levels are not');
  setEnvs(['STRIPE_PRICE_TEAM', 'STRIPE_PRICE_LEVEL_1', 'STRIPE_PRICE_LEVEL_3', 'STRIPE_PRICE_WHITE_GLOVE']);
  assert.deepEqual(offeredSizes().map((s) => s.id), ['team'], 'Managed is set up with us');
  assert.equal(sizeForPurchase(undefined).id, 'team', 'nothing named buys Team');
  assert.equal(sizeForPurchase('team').id, 'team');
  assert.equal(sizeForPurchase('level_1'), null);
  assert.equal(sizeForPurchase('level_3'), null);
  assert.equal(sizeForPurchase(4000).id, 'team', 'an older app names it by credits');
  // Plan fit by conversations a month (GET-1799), from the catalogue whatever Stripe has here.
  assert.equal(recommendedSize(0), 'team');
  assert.equal(recommendedSize(2000), 'team');
  assert.equal(recommendedSize(2001), 'white_glove');
  setEnvs(['STRIPE_PRICE_LEVEL_1', 'STRIPE_PRICE_LEVEL_3', 'STRIPE_PRICE_WHITE_GLOVE']);
  assert.equal(planIdFromPriceId('price_STRIPE_PRICE_LEVEL_3'), 'level_3');
  assert.equal(planIdFromPriceId('price_STRIPE_PRICE_WHITE_GLOVE'), 'white_glove');
  assert.equal(planIdFromPriceId('price_unknown'), null);
  for (const s of CREDIT_SIZES) assert.deepEqual(Object.keys(sizeForClient(s)), ['id', 'name', 'conversations'], `${s.id}: no price, credits or dollars to the client`);
  assert.deepEqual(CREDIT_SIZES.map((s) => [s.id, sizeForClient(s).name, sizeForClient(s).conversations]), [['team', 'Team', 2000]]);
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

test('Free gets a 402 team_required on the Team surfaces only; the trial, Team, comps and self-host pass (GET-1864)', async () => {
  const { trialEndedGate, teamFeatureOf } = await import('../src/lib/trialEndedGate.mjs');
  const past = { team_id: 't', plan_id: 'trial', status: 'trialing', trial_ends_at: '2020-01-01T00:00:00Z' };
  const run = async ({ sub = past, path = '/v2/accounts', method = 'GET', selfHosted = false }) => {
    let nexted = false, sent = null;
    const res = { status(c) { sent = { c }; return this; }, json(b) { sent.b = b; return this; } };
    await trialEndedGate({ workspaceId: 'w', baseUrl: path, path: '/', method }, res, () => { nexted = true; }, { subscription: async () => sub, selfHosted });
    return { nexted, sent };
  };
  const stopped = await run({});
  assert.equal(stopped.nexted, false);
  assert.equal(stopped.sent.c, 402);
  assert.equal(stopped.sent.b.error, 'team_required');
  assert.equal(stopped.sent.b.feature, 'companies');
  assert.equal(stopped.sent.b.plan, 'free');
  assert.ok(stopped.sent.b.upgrade_url);
  // Each Team surface, and what stays open on Free.
  for (const [path, feature] of [['/v2/inbox', 'inbox'], ['/v2/attention', 'inbox'], ['/v2/accounts', 'companies'], ['/v2/deals', 'companies'], ['/v2/people', 'people'], ['/v2/fields', 'data_model']]) {
    assert.equal(teamFeatureOf({ baseUrl: path, path: '/', method: 'GET' }), feature, path);
    assert.equal((await run({ path })).sent?.c, 402, path);
  }
  assert.equal(teamFeatureOf({ baseUrl: '/v2/workspace', path: '/crm-sync', method: 'POST' }), 'connections');
  assert.equal(teamFeatureOf({ baseUrl: '/v2/workspace', path: '/crm-sync', method: 'GET' }), null, 'reading the setting is fine');
  for (const path of ['/v2/gtm-brain', '/v2/workspace/whoami', '/v2/usage', '/v2/context', '/v2/query', '/v2/observations']) {
    assert.equal((await run({ path })).nexted, true, `${path} is on Free`);
  }
  assert.equal((await run({ sub: { plan_id: 'free', status: 'active' } })).sent.c, 402, 'a Free row');
  assert.equal((await run({ sub: null })).sent.c, 402, 'no row is Free');
  assert.equal((await run({ sub: { ...past, trial_ends_at: new Date(Date.now() + D).toISOString() } })).nexted, true, 'a running trial');
  assert.equal((await run({ sub: { team_id: 't', plan_id: 'team', status: 'active', stripe_subscription_id: 's' } })).nexted, true, 'Team');
  assert.equal((await run({ sub: { plan_id: 'custom', status: 'active', is_comp: true } })).nexted, true, 'comp');
  assert.equal((await run({ selfHosted: true })).nexted, true, 'self-host');
  const broken = await trialEndedGate({ workspaceId: 'w', baseUrl: '/v2/accounts', path: '/' }, {}, () => 'went on', { subscription: async () => { throw new Error('down'); }, selfHosted: false });
  assert.equal(broken, 'went on', 'fails open');
});

test('a canceled plan works 7 more days, then is on Free (GET-1455, GET-1869)', async () => {
  const { trialEndedGate } = await import('../src/lib/trialEndedGate.mjs');
  const { planIsLive } = await import('../src/lib/plans.mjs');
  const DAY = 86_400_000;
  const canceled = (daysAgo) => ({ team_id: 't', plan_id: 'team', status: 'canceled', stripe_subscription_id: 's', current_period_end: new Date(Date.now() - daysAgo * DAY).toISOString() });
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
  assert.equal(stopped.sent.b.error, 'team_required');
  assert.equal(stopped.sent.b.delete_after, undefined, 'nothing is deleted');
  assert.equal(planIsLive(canceled(8)), false);
});
