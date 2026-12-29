-- The reader names each fact's theme while it reads (GET-1845). A fact linked to the theme the reader
-- named is marked via = 'reader' in claim_themes, next to embedding (nearest theme), entity (its named
-- competitor), account (a vague competitor resolved by what the account uses) and human. The live
-- hook leaves a fact the reader themed alone, and the facts view (root_sql.facts theme_id) prefers the
-- reader's link. A theme the reader named is fact_themes.named_by = 'model', which nameThemes never
-- renames. Safe to re-run.

ALTER TABLE public.claim_themes DROP CONSTRAINT IF EXISTS claim_themes_via_check;
ALTER TABLE public.claim_themes ADD CONSTRAINT claim_themes_via_check
  CHECK (via = ANY (ARRAY['embedding'::text, 'entity'::text, 'account'::text, 'human'::text, 'reader'::text]));

COMMENT ON TABLE public.claim_themes IS 'GET-1840: which theme each fact is in, per category. via: reader (the theme the reader named while reading, GET-1845), embedding (nearest theme), entity (its named competitor), account (a vague competitor mention resolved by what the account uses), human.';
