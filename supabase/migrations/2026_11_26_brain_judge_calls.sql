-- The GTM Brain's match/tidy judge (GET-1429) queues a model call for the person's runner that belongs
-- to no reading job and no workflow run (feature 'brain:*'). The old check required one of the two, so
-- the insert failed and the judge never ran on own-plan workspaces. Allow brain calls too.
ALTER TABLE public.own_model_calls DROP CONSTRAINT IF EXISTS own_model_calls_job_or_run;
ALTER TABLE public.own_model_calls ADD CONSTRAINT own_model_calls_job_or_run
  CHECK (job_id IS NOT NULL OR automation_run_id IS NOT NULL OR feature LIKE 'brain:%');
