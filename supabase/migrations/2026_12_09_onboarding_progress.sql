-- GET-1865: one resumable onboarding state for every agent and the app.
--
-- Onboarding is the GTM Brain, the GTM audit and the roadmap. Their states are read from the work
-- itself (the Brain's setup run, the saved audit readings); this column holds only what cannot be:
-- the steps the user skipped for now and when onboarding was first done.
--
--   { "deferred": { "audit": { "at": iso, "by": user_id }, "roadmap": {...} }, "done_at": iso, "legacy": true }
--
-- Workspaces already set up before this (activated or completed through the old flows) are stamped
-- done here, once, so they are never sent back through onboarding.

ALTER TABLE public.workspaces
  ADD COLUMN IF NOT EXISTS onboarding_progress jsonb DEFAULT '{}'::jsonb NOT NULL;

UPDATE public.workspaces
   SET onboarding_progress = jsonb_build_object(
         'done_at', to_char(COALESCE(onboarding_activated_at, onboarding_completed_at) AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
         'legacy', true)
 WHERE onboarding_progress = '{}'::jsonb
   AND (onboarding_activated_at IS NOT NULL OR onboarding_completed_at IS NOT NULL);
