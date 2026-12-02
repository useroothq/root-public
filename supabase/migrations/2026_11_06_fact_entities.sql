-- The network (GET-1174): which people and accounts a fact names. A fact on Rhea that says
-- "considers giving Pia 5% advisory shares" is linked to Pia, so the two are connected with
-- the fact as the evidence (Hindsight's memory–entity links). Found in the text (method 'text'),
-- named by the engine ('engine'), or linked by a person ('person'). Archived, never deleted.
-- Additive and safe to re-run.
BEGIN;

CREATE TABLE IF NOT EXISTS public.fact_entities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  claim_id uuid NOT NULL,
  entity_id uuid NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  spoken text,
  method text NOT NULL DEFAULT 'text' CHECK (method IN ('text', 'engine', 'person')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS fact_entities_claim_entity ON public.fact_entities (claim_id, entity_id);
CREATE INDEX IF NOT EXISTS fact_entities_ws_entity ON public.fact_entities (workspace_id, entity_id) WHERE archived_at IS NULL;

ALTER TABLE public.fact_entities ENABLE ROW LEVEL SECURITY;

COMMIT;
