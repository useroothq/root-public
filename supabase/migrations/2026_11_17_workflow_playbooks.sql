-- The playbook library behind the Workflows gallery (GET-1376).
--
-- One row per playbook: the card the gallery shows (title, the short prompt, outputs) and the spec the
-- user's agent follows (spec_md, and the exact workflows in shapes). The repo's files
-- (apps/api/src/workflowPlaybooks/*.md) are the source; the API upserts them here at boot. System rows,
-- no workspace: nobody writes them but the server, so RLS is on with no policies (service role only).
CREATE TABLE IF NOT EXISTS public.workflow_playbooks (
  slug        text PRIMARY KEY,
  title       text NOT NULL,
  prompt      text NOT NULL,
  outputs     text[] NOT NULL DEFAULT '{}',
  sort_order  integer NOT NULL DEFAULT 99,
  spec_md     text NOT NULL,
  shapes      jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at  timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public.workflow_playbooks ENABLE ROW LEVEL SECURITY;
