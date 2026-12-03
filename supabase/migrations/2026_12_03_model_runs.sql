-- Every model run a workspace made, for Settings → Inference → Logs (GET-1752). One row per finished
-- run: what it was for, where it ran (our model on the server, or a person's Codex or Claude runner),
-- whether it worked, how long it took, and the error. Never the prompt or the answer: those hold other
-- people's words. Runs still waiting or running are read live from own_model_calls. Kept 30 days.
CREATE TABLE IF NOT EXISTS public.model_runs (
  id bigserial PRIMARY KEY,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  feature text NOT NULL,
  ran_on text NOT NULL,
  runner_host text,
  model text,
  status text NOT NULL,
  error text,
  started_at timestamptz NOT NULL,
  finished_at timestamptz NOT NULL DEFAULT now(),
  duration_ms integer,
  CONSTRAINT model_runs_ran_on_check CHECK (ran_on IN ('server', 'codex', 'claude', 'runner')),
  CONSTRAINT model_runs_status_check CHECK (status IN ('done', 'failed'))
);
CREATE INDEX IF NOT EXISTS model_runs_workspace_finished_idx ON public.model_runs (workspace_id, finished_at DESC);
ALTER TABLE public.model_runs ENABLE ROW LEVEL SECURITY;
