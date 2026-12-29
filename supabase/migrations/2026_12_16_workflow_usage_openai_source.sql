-- Allow direct OpenAI workflow runs in workflow_run_usage.source (GET-1944).
ALTER TABLE public.workflow_run_usage
  DROP CONSTRAINT IF EXISTS workflow_run_usage_source_check;

ALTER TABLE public.workflow_run_usage
  ADD CONSTRAINT workflow_run_usage_source_check
  CHECK (source = ANY (ARRAY['openrouter'::text, 'openai'::text, 'subscription'::text]));
