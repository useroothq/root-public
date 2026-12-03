-- Where all of a workspace's AI runs (GET-1740). 'ours': our models, as always. 'codex': every model
-- call that knows its workspace is queued for a Codex runner in it (`root runner`) and answered on that
-- person's ChatGPT plan. Separate from reading.mode and workflow_ai_source, which a runner's first
-- poll sets on its own: this one is only ever set by an admin choosing it.
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS ai_runs_on text NOT NULL DEFAULT 'ours';
DO $$ BEGIN
  ALTER TABLE public.workspaces ADD CONSTRAINT workspaces_ai_runs_on_check CHECK (ai_runs_on IN ('ours', 'codex'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- A call the door queues for a workspace's Codex runner has no job and no run: it is 'ai:<feature>'.
ALTER TABLE public.own_model_calls DROP CONSTRAINT IF EXISTS own_model_calls_job_or_run;
ALTER TABLE public.own_model_calls ADD CONSTRAINT own_model_calls_job_or_run
  CHECK (job_id IS NOT NULL OR automation_run_id IS NOT NULL OR feature LIKE 'brain:%' OR feature LIKE 'ai:%');
