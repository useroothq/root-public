-- A theme is a concept across categories (GET-1845): "Slow onboarding" gathers a pain about it, an
-- objection about it and an ask to fix it. fact_themes.category is now 'concept' for every theme but a
-- competitor's ('competitor', one per market entity, unchanged). The category a fact was said as stays
-- on its link (claim_themes.category, unchanged), so a theme still counts as a pain or an objection.
--
-- This only relabels the rows. Themes that were the same concept under two categories ("Slow setup" as
-- an objection and as a pain) are merged by the backfill, which lists the merges on a dry run first:
--   node src/backfillThemes.mjs --workspace <id> --consolidate [--apply]
-- Merged rows keep merged_into, so an old id still finds its theme, and the links move over keeping
-- their category. The code reads any row that is not 'competitor' as a concept, so it works before and
-- after this runs. No check constraint is added, so code deployed before this keeps working. Safe to
-- re-run.

UPDATE public.fact_themes SET category = 'concept', updated_at = now()
  WHERE category NOT IN ('competitor', 'concept') AND market_entity_id IS NULL;

COMMENT ON TABLE public.fact_themes IS 'GET-1840, GET-1845: a workspace''s themes. category is concept (one recurring problem or ask, whatever kind of fact says it; the kind stays on claim_themes.category) or competitor (one per market entity). description is the catalog definition: what belongs and what does not. merged_into points a merged theme at its survivor.';
COMMENT ON TABLE public.claim_themes IS 'GET-1840, GET-1845: which theme each fact is in, keyed by the fact and the category it was said as (a claim category or a Pulse tag); a fact under its category and a tag points both links at the same concept. via: reader (the reader''s or the backfill''s choice against the catalog), embedding (nearest theme), entity (its named competitor), account (a vague competitor mention resolved by what the account uses), human.';
