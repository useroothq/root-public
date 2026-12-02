-- Everything reads on your own plan (GET-1289). A workspace reads either on our credits ('hosted',
-- as before) or on its people's own Claude or ChatGPT plans ('own_plan'). In own-plan mode new
-- conversations are filed unread and a standing read on each person's runner reads them.
--
-- reading: { mode: 'hosted' | 'own_plan', fallback_after_hours: int | null }
--   fallback_after_hours: when every runner has been away this long, read on credits instead. Null: never.
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS reading jsonb NOT NULL DEFAULT '{"mode":"hosted"}'::jsonb;

-- A person's runner (GET-1293): `nous runner`, answering their model calls on their own plan. One
-- row per machine; `last_seen_at` is its heartbeat, `limited_until` when its plan's limit lifts.
CREATE TABLE IF NOT EXISTS public.own_model_runners (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  host text NOT NULL,
  agent text NOT NULL,
  version text,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  limited_until timestamptz,
  answered integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, user_id, host)
);
CREATE INDEX IF NOT EXISTS own_model_runners_seen ON public.own_model_runners (workspace_id, last_seen_at DESC);
ALTER TABLE public.own_model_runners ENABLE ROW LEVEL SECURITY;

-- The runner leases every call waiting on its person, across their jobs (GET-1290).
CREATE INDEX IF NOT EXISTS own_model_calls_owner_status ON public.own_model_calls (workspace_id, owner_user_id, status, created_at);
