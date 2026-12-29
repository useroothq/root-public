-- Drop 36 retired zero-reference tables, 1 retired view, and 4 orphan functions (GET-1999).
-- Verified 0 runtime references across apps/{api,worker,frontend,mcp,cli}/src and packages/core/src.
-- Keeps all live RevOps Domains, GTM Audit (gtm_audit_snapshots, gtm_audit_readings),
-- and live Revenue Intelligence tables (ri_decisions, ri_recommendations, ri_rules,
-- ri_preferences, ri_constraints, ri_decision_traces, ri_observations) intact.

-- 1. Retired Revbox product (10 tables + 3 orphan functions)
DROP TABLE IF EXISTS public.revbox_builder_sessions CASCADE;
DROP TABLE IF EXISTS public.revbox_dataset_rows CASCADE;
DROP TABLE IF EXISTS public.revbox_datasets CASCADE;
DROP TABLE IF EXISTS public.revbox_deliveries CASCADE;
DROP TABLE IF EXISTS public.revbox_events CASCADE;
DROP TABLE IF EXISTS public.revbox_jobs CASCADE;
DROP TABLE IF EXISTS public.revbox_members CASCADE;
DROP TABLE IF EXISTS public.revbox_runs CASCADE;
DROP TABLE IF EXISTS public.revbox_usage CASCADE;
DROP TABLE IF EXISTS public.revbox_webhook_keys CASCADE;
DROP FUNCTION IF EXISTS public.queue_revbox_campaign_completion() CASCADE;
DROP FUNCTION IF EXISTS public.record_revbox_usage(uuid, uuid, text, integer, numeric) CASCADE;
DROP FUNCTION IF EXISTS public.revbox_run_costs(uuid) CASCADE;

-- 2. Retired outbound campaigns and lead lists (5 tables + 1 view)
DROP VIEW IF EXISTS public.lead_lists CASCADE;
DROP TABLE IF EXISTS public.campaign_briefs CASCADE;
DROP TABLE IF EXISTS public.campaign_messages CASCADE;
DROP TABLE IF EXISTS public.campaign_stats CASCADE;
DROP TABLE IF EXISTS public.lead_bulk_jobs CASCADE;
DROP TABLE IF EXISTS public.lead_suppressions CASCADE;

-- 3. Retired Insights Board — GET-1299 (6 tables)
DROP TABLE IF EXISTS public.gtm_insight_interpretations CASCADE;
DROP TABLE IF EXISTS public.insight_rows CASCADE;
DROP TABLE IF EXISTS public.insight_tags CASCADE;
DROP TABLE IF EXISTS public.insight_topic_recommendations CASCADE;
DROP TABLE IF EXISTS public.insight_topic_state CASCADE;
DROP TABLE IF EXISTS public.insight_topics CASCADE;

-- 4. Retired Phase-0 RI tables — GET-1302 (5 tables; live ri_decisions/ri_rules/ri_recommendations stay)
DROP TABLE IF EXISTS public.ri_behaviors CASCADE;
DROP TABLE IF EXISTS public.ri_engine_runs CASCADE;
DROP TABLE IF EXISTS public.ri_global_priors CASCADE;
DROP TABLE IF EXISTS public.ri_observation_versions CASCADE;
DROP TABLE IF EXISTS public.ri_playbooks CASCADE;

-- 5. Orphan / superseded tables (10 tables + 1 orphan function)
DROP TABLE IF EXISTS public.brain_map_state CASCADE;
DROP TABLE IF EXISTS public.coaching_notes CASCADE;
DROP TABLE IF EXISTS public.identifier_normalisation_conflicts CASCADE;
DROP TABLE IF EXISTS public.linear_issue_links CASCADE;
DROP TABLE IF EXISTS public.noema_categories CASCADE;
DROP TABLE IF EXISTS public.pillar_touches CASCADE;
DROP TABLE IF EXISTS public.signup_stats CASCADE;
DROP TABLE IF EXISTS public.workspace_apps CASCADE;
DROP TABLE IF EXISTS public.workspace_features CASCADE;
DROP FUNCTION IF EXISTS public.increment_signup_count() CASCADE;
