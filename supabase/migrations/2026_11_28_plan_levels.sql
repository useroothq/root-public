-- One plan at levels (GET-1445): move every subscriptions.plan_id onto the new ids.
--
-- New ids: level_1 .. level_5, white_glove, enterprise, trial (packages/core/src/planLevels.mjs).
-- The code already reads every old id the same way (LEGACY_PLAN_IDS), so this can run any time after
-- the deploy; run it soon, because until it does a Free row reads as "no plan" and stops reading.
--
--   custom, headless, growth, workspace, team, managed, enterprise (the old operated family)  -> level_5
--   any comped row not already on a current level id                                          -> level_5
--   a no-card trial row (trialing, no Stripe subscription, an end date)                        -> trial
--   api, starter, pro, scale, solo (the old self-serve ids)                                    -> level_1
--   free (no Stripe subscription, not comped)                                                  -> a fresh 7-day trial
--
-- Check before running (read only):
--   select plan_id, status, is_comp, (stripe_subscription_id is not null) as stripe, count(*)
--   from subscriptions group by 1, 2, 3, 4 order by 1, 2;
-- Anything not covered above (an id we never wrote) is left as it is and reads as no plan.
--
-- Not applied by the PR. Bennet applies it by hand after merge, like the other billing migrations.

begin;

-- Old operated plans, and every comp, are level 5 (decided 2026-11-19). A comp already put on a
-- current level id by hand keeps it. 'enterprise' here is the OLD alias of custom: no row carries the
-- new Enterprise id before this runs.
update subscriptions
   set plan_id = 'level_5', plan_name = 'level_5', updated_at = now()
 where plan_id in ('custom', 'headless', 'growth', 'workspace', 'team', 'managed', 'enterprise')
    or (is_comp and plan_id not in ('level_1', 'level_2', 'level_3', 'level_4', 'level_5', 'white_glove'));

-- No-card trials written as the old self-serve plan keep their end date.
update subscriptions
   set plan_id = 'trial', plan_name = 'trial', updated_at = now()
 where plan_id in ('api', 'starter', 'pro', 'scale', 'solo')
   and status = 'trialing' and stripe_subscription_id is null and not is_comp and trial_ends_at is not null;

-- The old self-serve plans (paying through Stripe, or an old hand-made row) are level 1. A paying
-- row's level follows its Stripe price on the next webhook once STRIPE_PRICE_LEVEL_* are set.
update subscriptions
   set plan_id = 'level_1', plan_name = 'level_1', updated_at = now()
 where plan_id in ('api', 'starter', 'pro', 'scale', 'solo');

-- Free is gone: a Free workspace starts a fresh 7-day trial ($10 usage, 1,000 credits).
update subscriptions
   set plan_id = 'trial', plan_name = 'trial', status = 'trialing',
       trial_ends_at = now() + interval '7 days',
       current_period_start = now(), current_period_end = now() + interval '7 days',
       updated_at = now()
 where plan_id = 'free' and stripe_subscription_id is null and not is_comp;

-- New rows default to the trial, never to an old id.
alter table subscriptions alter column plan_name set default 'trial';

commit;
