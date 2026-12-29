-- GET-1869: the Team trial is 14 days from signup (it was 7). Trials still running when this ships
-- move to their team's signup + 14 days. Ended trials stay as they are: they resolve to Free
-- (planLevels.resolvePlan), keep their data, and are not reopened. Comps and Stripe subscriptions
-- are untouched. Data only, no schema change; safe to run twice (it only ever moves an end later).
update subscriptions s
   set trial_ends_at = t.created_at + interval '14 days',
       current_period_end = t.created_at + interval '14 days'
  from teams t
 where t.id = s.team_id
   and s.status = 'trialing'
   and s.stripe_subscription_id is null
   and not coalesce(s.is_comp, false)
   and s.trial_ends_at > now()
   and s.trial_ends_at < t.created_at + interval '14 days';
