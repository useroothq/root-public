-- GTM audit readings (GET-1672): what each run of the audit found, so the next run can say what
-- improved and what slipped. A reading cannot be rebuilt later (the CRM moves on), so it is kept.
--
-- One row per workspace, per day, per rubric version: a second run the same day replaces the first.
-- `results` keeps each check's id, version, status, counts, rate, colour and up to ten sample record
-- ids; never record content. Read and written by the API's service role only.
--
-- Idempotent: safe to re-run. Apply by hand like every Cloud migration:
--   supabase db query --linked -f supabase/cloud/migrations/2026_12_01_gtm_audit_readings.sql

create table if not exists public.gtm_audit_readings (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces(id) on delete cascade,
  taken_on       date not null,
  taken_at       timestamptz not null default now(),
  rubric_version text not null,
  -- 'warehouse' (our CRM sync) or 'agent_import' (the user's own connector, GET-1677).
  source         text not null,
  counts         jsonb not null default '{}'::jsonb,
  scorecard      jsonb not null default '[]'::jsonb,
  results        jsonb not null default '[]'::jsonb,
  unique (workspace_id, taken_on, rubric_version)
);
create index if not exists gtm_audit_readings_ws_taken_idx
  on public.gtm_audit_readings (workspace_id, taken_at desc);

alter table public.gtm_audit_readings enable row level security;
revoke all on public.gtm_audit_readings from anon, authenticated;
grant all on public.gtm_audit_readings to service_role;
