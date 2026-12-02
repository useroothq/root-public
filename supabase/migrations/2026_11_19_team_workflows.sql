-- In-app workflows on the Team plan (GET-1438).
--
-- A workflow built in the app is an agent_routines row with runtime = 'team': the agent instructions
-- (prompt), the model it runs on (a key from apps/api/src/cloud/config/teamWorkflowModels.mjs), a
-- short description, its channels and an optional memory note. Rows an agent made over MCP keep
-- runtime NULL and run on the step engine as before.
--
-- We pay OpenRouter for these runs and charge usage: workflow_run_usage keeps one row per run (model,
-- tokens, what it cost us, the billable amount), for billing to read. A row outlives its workflow and
-- its run (SET NULL), because a charge must not disappear with them. billed_at is billing's to set.
ALTER TABLE public.agent_routines ADD COLUMN IF NOT EXISTS runtime text;
ALTER TABLE public.agent_routines ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE public.agent_routines ADD COLUMN IF NOT EXISTS model text;
ALTER TABLE public.agent_routines ADD COLUMN IF NOT EXISTS channels jsonb NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE public.agent_routines ADD COLUMN IF NOT EXISTS memory_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE public.agent_routines ADD COLUMN IF NOT EXISTS memory_md text;

DO $$ BEGIN
  ALTER TABLE public.agent_routines ADD CONSTRAINT agent_routines_runtime_check CHECK (runtime IS NULL OR runtime = 'team');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

COMMENT ON COLUMN public.agent_routines.runtime IS 'NULL: made by an agent over MCP, runs on the step engine. team: built in the app on the Team plan, runs its prompt on an OpenRouter model (GET-1438).';

-- A new in-app workflow is a draft with no instructions yet: it makes nothing until it has them, and
-- it cannot go live or run without them (the API refuses both).
ALTER TABLE public.agent_routines DROP CONSTRAINT IF EXISTS agent_routines_makes_something;
ALTER TABLE public.agent_routines ADD CONSTRAINT agent_routines_makes_something CHECK (
  runtime IS NOT DISTINCT FROM 'team'
  OR artifact IS NOT NULL
  OR (prompt IS NOT NULL AND length(btrim(prompt)) > 0)
  OR (steps IS NOT NULL AND jsonb_typeof(steps) = 'array' AND jsonb_array_length(steps) > 0)
);

CREATE TABLE IF NOT EXISTS public.workflow_run_usage (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  routine_id          uuid REFERENCES public.agent_routines(id) ON DELETE SET NULL,
  run_id              uuid REFERENCES public.agent_routine_runs(id) ON DELETE SET NULL,
  user_id             uuid,
  model               text NOT NULL,
  provider_model      text NOT NULL,
  -- openrouter: our models, billed. subscription (next): the owner's own Claude or Codex via nous runner, billable 0.
  source              text NOT NULL DEFAULT 'openrouter' CHECK (source IN ('openrouter', 'subscription')),
  input_tokens        integer NOT NULL DEFAULT 0,
  output_tokens       integer NOT NULL DEFAULT 0,
  cached_input_tokens integer NOT NULL DEFAULT 0,
  cost_usd            numeric(12,6) NOT NULL DEFAULT 0,
  billable_usd        numeric(12,6) NOT NULL DEFAULT 0,
  billed_at           timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS workflow_run_usage_workspace_month ON public.workflow_run_usage (workspace_id, created_at);
CREATE INDEX IF NOT EXISTS workflow_run_usage_routine ON public.workflow_run_usage (routine_id, created_at DESC);
CREATE INDEX IF NOT EXISTS workflow_run_usage_run ON public.workflow_run_usage (run_id);
-- Server only: the API writes it with the service role, billing reads it the same way.
ALTER TABLE public.workflow_run_usage ENABLE ROW LEVEL SECURITY;
