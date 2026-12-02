-- The fix-first roadmap (GET-1672), kept on the audit reading of the day it was built: the fix ids in
-- order and the findings each closes. The next roadmap compares against it to say which fixes the team
-- closed since. whoami counts readings that carry one, so the roadmap stops being a setup step once kept.
--
-- Idempotent: safe to re-run. Apply by hand like every Cloud migration, AFTER
-- 2026_12_01_gtm_audit_readings.sql:
--   supabase db query --linked -f supabase/cloud/migrations/2026_12_02_gtm_audit_roadmap.sql

alter table public.gtm_audit_readings add column if not exists roadmap jsonb;
