-- A workflow's AI steps on the customer's own Claude or Codex (GET-1374).
--
-- A workflow's model call joins the queue a person's runner already answers (own_model_calls), tied
-- to the run that waits on it instead of a reading job. The run parks in the existing 'waiting'
-- status (no status change needed); the answer moves its resume_at to now.
ALTER TABLE public.own_model_calls ALTER COLUMN job_id DROP NOT NULL;
ALTER TABLE public.own_model_calls ADD COLUMN IF NOT EXISTS automation_run_id uuid REFERENCES public.agent_routine_runs(id) ON DELETE CASCADE;
DO $$ BEGIN
  ALTER TABLE public.own_model_calls ADD CONSTRAINT own_model_calls_job_or_run CHECK (job_id IS NOT NULL OR automation_run_id IS NOT NULL);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
CREATE INDEX IF NOT EXISTS own_model_calls_run ON public.own_model_calls (automation_run_id) WHERE automation_run_id IS NOT NULL;

-- Who pays for a workspace's workflow AI steps: its people's own plans (the default), or credits
-- (the server-side model, as before). Only own_plan is offered for now.
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS workflow_ai_source text NOT NULL DEFAULT 'own_plan';
DO $$ BEGIN
  ALTER TABLE public.workspaces ADD CONSTRAINT workspaces_workflow_ai_source_check CHECK (workflow_ai_source IN ('own_plan', 'credits'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
