-- Written briefs on a record (GET-1800): one row per record and brief, "Where it stands" and one
-- per topic. Written from the record's facts, rewritten when they change (fact_hash). The body
-- carries markers ([[f:<claim id>]], [[p:<entity id>]], [[c:…]], [[d:…]]) the page renders as
-- quote cards and chips; entities is the snapshot of the records it names.
-- Served only through the api (service role), like intel_topics: RLS on, no policies.

CREATE TABLE IF NOT EXISTS public.record_briefs (
    workspace_id uuid NOT NULL,
    entity_id uuid NOT NULL,
    key text NOT NULL,
    title text NOT NULL,
    question text NOT NULL,
    body text,
    fact_ids text[] DEFAULT '{}'::text[] NOT NULL,
    fact_hash text NOT NULL,
    entities jsonb DEFAULT '{}'::jsonb NOT NULL,
    status text DEFAULT 'ok'::text NOT NULL,
    model text,
    refreshed_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT record_briefs_pkey PRIMARY KEY (workspace_id, entity_id, key),
    CONSTRAINT record_briefs_status_check CHECK (status IN ('ok', 'failed'))
);

ALTER TABLE public.record_briefs ENABLE ROW LEVEL SECURITY;
