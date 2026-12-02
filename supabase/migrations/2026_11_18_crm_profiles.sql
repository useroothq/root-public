-- The team's CRM profile (GET-1381): how this workspace uses HubSpot.
--
-- One row per workspace and CRM. `detected` is what the last sync read (every deal pipeline with its
-- stages as won, lost or open from HubSpot's own stage metadata, and the deal properties that look
-- like a lost reason, won reason, competitor or churn reason, custom ones included). `profile` is what
-- the sync and the win/loss workflows follow once `confirmed_at` is set: the agent shows it to the user
-- and confirms it, as is or edited (MCP workflows, action crm_profile). Unconfirmed, nothing changes.
--
-- Additive: a new table and one partial index. The table is written only by the server (service role): RLS on, no policies.
CREATE TABLE IF NOT EXISTS public.crm_profiles (
  workspace_id  uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  provider      text NOT NULL DEFAULT 'hubspot',
  detected      jsonb,
  profile       jsonb,
  confirmed_at  timestamptz,
  confirmed_by  text,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (workspace_id, provider)
);
ALTER TABLE public.crm_profiles ENABLE ROW LEVEL SECURITY;

-- The workflow history reads (GET-1381) are found by their reason: a small partial index keeps that
-- lookup off the whole job table.
CREATE INDEX IF NOT EXISTS contact_enrichment_jobs_workflow_history
  ON public.contact_enrichment_jobs (workspace_id, created_at DESC)
  WHERE (state->>'reason') = 'workflow_history';
