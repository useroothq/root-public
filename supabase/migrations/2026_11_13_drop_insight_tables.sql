-- GET-1305: drop the insight tables nothing in the code reads or writes any more.
--
-- Applied to production on 2026-11-13 after Bennet's go. A self-hosted install applies it on its next
-- start like any migration: nothing in the code reads or writes these tables any more.
--
-- What wrote and read them, all removed by GET-1302 / GET-1305:
--   insight_patterns, insight_pattern_members  the insight engine's hourly rebuild
--                                               (worker insightPatterns / insightInterpretations,
--                                               core rebuildInsightPatterns and interpretPattern)
--   gtm_insight_interpretations                 the GTM insights interpretation job
--                                               (worker cloud/gtmInterpretations, core cloud/gtmInterpretation)
--   reporting_insight_state                     the Reporting page's per-role state (/api/reporting)
--
-- Kept on purpose, because code still reads or writes them: insights, insight_items, insight_rows,
-- insight_tags, insight_themes, insight_topics, insight_topic_state, insight_topic_recommendations.
--
-- `if exists` throughout: gtm_insight_interpretations is a Cloud table and reporting_insight_state
-- was created on production only, so a self-hosted database may have neither.

BEGIN;

-- Members first: they reference insight_patterns.
DROP TABLE IF EXISTS public.insight_pattern_members;
DROP TABLE IF EXISTS public.insight_patterns;
DROP TABLE IF EXISTS public.gtm_insight_interpretations;
DROP TABLE IF EXISTS public.reporting_insight_state;

COMMIT;
