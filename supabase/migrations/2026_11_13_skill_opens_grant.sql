-- The API (service_role) could not read or write workspace_skill_opens (2026_11_02_skill_opens.sql
-- created it without grants), so Artifacts > Skills failed with internal_error for operators.
-- Applied to the infra database on 2026-11-13.
grant select, insert, update, delete on table public.workspace_skill_opens to service_role;
grant usage, select on sequence public.workspace_skill_opens_id_seq to service_role;
