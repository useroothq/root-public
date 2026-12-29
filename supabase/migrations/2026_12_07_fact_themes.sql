-- Themes (GET-1840): concept resolution next to identity resolution. Facts that say the same thing
-- ("slow setup", "the first week was a slog", "it took longer than you said") join one theme, so an
-- agent can count a theme across accounts without it being defined in code.
--
-- A theme lives within one category: a claim category (pain, objection, goal, requirement, ...) or a
-- Pulse tag (friction, bug, feature_ask, ...). A new fact joins the nearest theme of its category by
-- embedding cosine above a threshold, else starts one (core themes/themes.mjs). A competitor theme is
-- one per market entity (market_entities, GET-1049), not a cluster. Themes sit under the Pulse's
-- topics (memory_topics, fact_topics): a topic is the subject ("Onboarding"), a theme the one thing
-- said about it that can be counted ("setup takes longer than promised").
--
-- A merge keeps the old row with merged_into pointing at the survivor; claim_themes rows move.
-- Everything here is derived and rebuildable from claims. Served only through the api (service
-- role): RLS on, no policies.
--
-- claim_themes is keyed (claim_id, category): one theme per fact per category, so a later facts
-- view joins claim_id → theme_id → name in one step.

CREATE TABLE IF NOT EXISTS public.fact_themes (
    id uuid DEFAULT gen_random_uuid() NOT NULL,
    workspace_id uuid NOT NULL,
    category text NOT NULL,
    name text NOT NULL,
    description text,
    market_entity_id uuid,
    centroid public.vector(1536),
    fact_count integer DEFAULT 0 NOT NULL,
    named_by text DEFAULT 'code'::text NOT NULL,
    merged_into uuid,
    first_said_at timestamp with time zone,
    last_said_at timestamp with time zone,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT fact_themes_pkey PRIMARY KEY (id),
    CONSTRAINT fact_themes_named_by_check CHECK (named_by = ANY (ARRAY['code'::text, 'model'::text, 'human'::text])),
    CONSTRAINT fact_themes_merged_into_fkey FOREIGN KEY (merged_into) REFERENCES public.fact_themes(id) ON DELETE SET NULL,
    CONSTRAINT fact_themes_market_entity_id_fkey FOREIGN KEY (market_entity_id) REFERENCES public.market_entities(id) ON DELETE SET NULL
);

COMMENT ON TABLE public.fact_themes IS 'GET-1840: a workspace''s themes, facts that say the same thing within one category, grouped by embedding (competitors: one per market entity). merged_into points a merged theme at its survivor.';

CREATE INDEX IF NOT EXISTS fact_themes_category ON public.fact_themes USING btree (workspace_id, category) WHERE (merged_into IS NULL);
CREATE UNIQUE INDEX IF NOT EXISTS fact_themes_market_entity ON public.fact_themes USING btree (workspace_id, category, market_entity_id) WHERE (market_entity_id IS NOT NULL AND merged_into IS NULL);

CREATE TABLE IF NOT EXISTS public.claim_themes (
    workspace_id uuid NOT NULL,
    claim_id uuid NOT NULL,
    category text NOT NULL,
    theme_id uuid NOT NULL,
    similarity real,
    via text DEFAULT 'embedding'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT claim_themes_pkey PRIMARY KEY (claim_id, category),
    CONSTRAINT claim_themes_via_check CHECK (via = ANY (ARRAY['embedding'::text, 'entity'::text, 'account'::text, 'human'::text])),
    CONSTRAINT claim_themes_claim_id_fkey FOREIGN KEY (claim_id) REFERENCES public.claims(id) ON DELETE CASCADE,
    CONSTRAINT claim_themes_theme_id_fkey FOREIGN KEY (theme_id) REFERENCES public.fact_themes(id) ON DELETE CASCADE
);

COMMENT ON TABLE public.claim_themes IS 'GET-1840: which theme each fact is in, per category. via: embedding (nearest theme), entity (its named competitor), account (a vague competitor mention resolved by what the account uses), human.';

CREATE INDEX IF NOT EXISTS claim_themes_theme ON public.claim_themes USING btree (workspace_id, theme_id);

ALTER TABLE public.fact_themes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.claim_themes ENABLE ROW LEVEL SECURITY;
