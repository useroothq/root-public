// The level catalogue (GET-1445): one plan, priced per workspace, at levels.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEVELS, ENTERPRISE, FREE, TRIAL, PLAN_IDS, LEVEL_IDS, TEAM_FEATURES, normalizePlanId, levelById, planDisplayName, nextLevel,
  resolvePlan, allowanceOf, stripePriceIdFor, levelIdFromPriceId, planIncludes,
} from '../src/planLevels.mjs';

test('the levels carry the agreed price, conversations, usage ceiling and credits', () => {
  const table = Object.fromEntries(LEVELS.map((l) => [l.id, [l.priceUsd, l.includedConversations, l.includedUsageUsd, l.includedCredits]]));
  assert.deepEqual(table, {
    level_1: [79, 500, 20, 3_000],
    team: [149, 2_000, 80, 4_000],
    level_2: [199, 2_000, 80, 4_000],
    level_3: [279, 4_000, 80, 8_000],
    level_4: [529, 8_000, 160, 16_000],
    level_5: [999, 16_000, 320, 32_000],
    white_glove: [3_000, null, 500, 50_000],
  });
  assert.equal(levelById('white_glove').minimumMonths, 3);
  assert.deepEqual([ENTERPRISE.id, ENTERPRISE.priceUsd, ENTERPRISE.includedUsageUsd, ENTERPRISE.includedCredits], ['enterprise', null, null, null]);
  assert.deepEqual(PLAN_IDS, ['free', ...LEVEL_IDS, 'enterprise', 'trial']);
  assert.deepEqual([FREE.id, FREE.priceUsd, FREE.includedCredits], ['free', 0, 0]);
  // Team ($149) is the one plan sold by itself (GET-1869); Managed and Enterprise are set up with us.
  assert.deepEqual(LEVELS.filter((l) => l.selfServe).map((l) => l.id), ['team']);
});

test('the trial is a 14-day Team trial with $10 usage and 1,000 credits', () => {
  assert.deepEqual([TRIAL.days, TRIAL.usageUsd, TRIAL.credits, TRIAL.name], [14, 10, 1_000, 'Team trial']);
});

test('each level bills on its own Stripe price, read from env', () => {
  const env = { STRIPE_PRICE_LEVEL_1: 'price_l1', STRIPE_PRICE_LEVEL_5: 'price_l5', STRIPE_PRICE_WHITE_GLOVE: 'price_wg' };
  assert.equal(stripePriceIdFor('level_1', env), 'price_l1');
  assert.equal(stripePriceIdFor('level_2', env), null);
  assert.equal(stripePriceIdFor('enterprise', env), null);
  assert.equal(levelIdFromPriceId('price_l5', env), 'level_5');
  assert.equal(levelIdFromPriceId('price_wg', env), 'white_glove');
  assert.equal(levelIdFromPriceId('price_unknown', env), null);
  assert.equal(levelIdFromPriceId(null, env), null);
  assert.equal(new Set(LEVELS.map((l) => l.stripePriceEnv)).size, LEVELS.length);
});

test('old plan ids resolve to the level they became; free and team are plans of their own', () => {
  for (const id of ['custom', 'headless', 'growth', 'workspace', 'managed']) assert.equal(normalizePlanId(id), 'level_5', id);
  for (const id of ['api', 'starter', 'pro', 'scale']) assert.equal(normalizePlanId(id), 'level_1', id);
  assert.equal(normalizePlanId('free'), 'free');
  assert.equal(normalizePlanId('team'), 'team');
  assert.equal(normalizePlanId('junk'), null);
  assert.equal(normalizePlanId('LEVEL_3'), 'level_3');
  assert.equal(normalizePlanId(undefined), null);
});

const DAY = 86_400_000;
const NOW = Date.parse('2026-11-19T12:00:00Z');

test('every workspace resolves to a level, the trial, or Free', () => {
  assert.deepEqual(resolvePlan(null), { kind: 'free', planId: 'free', level: FREE });
  assert.equal(resolvePlan({ plan_id: 'level_3', status: 'active' }).planId, 'level_3');
  assert.equal(resolvePlan({ plan_id: 'team', status: 'active', stripe_subscription_id: 's' }).planId, 'team');
  assert.equal(resolvePlan({ plan_id: 'enterprise', status: 'active' }).kind, 'level');
  assert.equal(resolvePlan({ plan_id: 'free', status: 'active' }).kind, 'free');
  assert.equal(resolvePlan({ plan_id: 'level_2', status: 'canceled' }).kind, 'free');
  assert.equal(resolvePlan({ plan_id: 'junk', status: 'active' }).kind, 'free');
  assert.equal(resolvePlan({ plan_id: 'level_2', status: 'past_due' }).planId, 'level_2');
});

test('custom plans and comped teams are on level 5', () => {
  assert.equal(resolvePlan({ plan_id: 'custom', status: 'active' }).planId, 'level_5');
  assert.equal(resolvePlan({ plan_id: 'api', status: 'active', is_comp: true }).planId, 'level_5');
  assert.equal(resolvePlan({ plan_id: 'free', status: 'canceled', is_comp: true }).planId, 'level_5');
  assert.equal(resolvePlan({ plan_id: 'white_glove', status: 'active', is_comp: true }).planId, 'white_glove');
  assert.equal(resolvePlan({ plan_id: 'level_2', status: 'active', is_comp: true }).planId, 'level_2', 'a comp put on a level by hand keeps it');
  assert.equal(resolvePlan({ plan_id: 'custom', status: 'active', is_comp: true }).planId, 'level_5');
});

test('a no-card trial resolves to the trial, running or ended', () => {
  const running = resolvePlan({ plan_id: 'trial', status: 'trialing', trial_ends_at: new Date(NOW + 3 * DAY).toISOString() }, NOW);
  assert.equal(running.kind, 'trial');
  assert.equal(running.ended, false);
  const endsAt = new Date(NOW - DAY).toISOString();
  const ended = resolvePlan({ plan_id: 'trial', status: 'trialing', trial_ends_at: endsAt }, NOW);
  // An ended trial drops to Free (GET-1869) and remembers when it ended.
  assert.deepEqual([ended.kind, ended.planId, ended.trialEndsAt], ['free', 'free', endsAt]);
  // An old trial row written as 'api' is still the trial.
  assert.equal(resolvePlan({ plan_id: 'api', status: 'trialing', trial_ends_at: new Date(NOW + DAY).toISOString() }, NOW).kind, 'trial');
  // A Stripe trial on a level is that level.
  assert.equal(resolvePlan({ plan_id: 'level_1', status: 'trialing', trial_ends_at: new Date(NOW + DAY).toISOString(), stripe_subscription_id: 'sub_1' }, NOW).planId, 'level_1');
});

test('allowances: conversations, usage dollars and credits, none is zero, enterprise has no limit', () => {
  assert.deepEqual(allowanceOf(resolvePlan({ plan_id: 'level_4', status: 'active' })), { conversations: 8_000, usageUsd: 160, credits: 16_000 });
  assert.deepEqual(allowanceOf(resolvePlan({ plan_id: 'trial', status: 'trialing', trial_ends_at: new Date(NOW + DAY).toISOString() }, NOW)), { conversations: 500, usageUsd: 10, credits: 1_000 });
  assert.deepEqual(allowanceOf(resolvePlan(null)), { conversations: 0, usageUsd: 0, credits: 0 });
  assert.deepEqual(allowanceOf(resolvePlan({ plan_id: 'enterprise', status: 'active' })), { conversations: null, usageUsd: null, credits: null });
});

test('names and the way up', () => {
  assert.equal(planDisplayName('team'), 'Team');
  assert.equal(planDisplayName('level_2'), 'Team (2026-11)');
  assert.equal(planDisplayName('custom'), 'Level 5');
  assert.equal(planDisplayName('trial'), 'Team trial');
  assert.equal(planDisplayName('free'), 'Free');
  assert.equal(planDisplayName(null), 'Free');
  assert.equal(nextLevel(null).id, 'team');
  assert.equal(nextLevel('free').id, 'team');
  assert.equal(nextLevel('level_1').id, 'team');
  // Past Team the way up is Managed, with us.
  assert.equal(nextLevel('team'), null);
  assert.equal(nextLevel('level_2'), null);
  assert.equal(nextLevel('level_5'), null);
});

test('Free has the Brain, audit and roadmap; Team, the trial and every level add the rest (GET-1864)', () => {
  assert.deepEqual([...TEAM_FEATURES], ['inbox', 'companies', 'people', 'data_model', 'connections']);
  const free = resolvePlan(null);
  const ended = resolvePlan({ plan_id: 'trial', status: 'trialing', trial_ends_at: new Date(NOW - DAY).toISOString() }, NOW);
  const trial = resolvePlan({ plan_id: 'trial', status: 'trialing', trial_ends_at: new Date(NOW + DAY).toISOString() }, NOW);
  const team = resolvePlan({ plan_id: 'team', status: 'active', stripe_subscription_id: 's' }, NOW);
  const comp = resolvePlan({ plan_id: 'custom', status: 'active', is_comp: true }, NOW);
  const grace = resolvePlan({ plan_id: 'team', status: 'canceled', stripe_subscription_id: 's', current_period_end: new Date(NOW - DAY).toISOString() }, NOW);
  for (const f of TEAM_FEATURES) {
    assert.equal(planIncludes(free, f), false, f);
    assert.equal(planIncludes(ended, f), false, f);
    for (const p of [trial, team, comp, grace]) assert.equal(planIncludes(p, f), true, `${p.planId} ${f}`);
  }
  // Anything not on the Team list is on every plan, Free included.
  for (const f of ['brain', 'audit', 'roadmap', 'home', 'plays']) assert.equal(planIncludes(free, f), true, f);
  assert.deepEqual(allowanceOf(free), { conversations: 0, usageUsd: 0, credits: 0 });
});
