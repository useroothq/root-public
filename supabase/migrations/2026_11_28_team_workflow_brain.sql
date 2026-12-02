-- Team workflows (GET-1438): the Brain switch in Advanced. On (the default): the workflow reads the
-- Brain and may suggest updates to it, which a person accepts or dismisses in the Brain.
ALTER TABLE public.agent_routines ADD COLUMN IF NOT EXISTS brain_enabled boolean NOT NULL DEFAULT true;
