-- GTM audit snapshots (GET-1677): the CRM records the user's own agent read through its connector and
-- sent for the audit (records mode). Root does not sync the customer's CRM for now, so it keeps what
-- the agent sends: a later CRM sync builds on it instead of starting over, and a re-run (the audit's
-- interview answers) reads it instead of an empty warehouse.
--
-- Records and dates only, never content: the API drops every field outside the audit's list before
-- anything is kept (apps/api/src/cloud/lib/gtmAudit/agentSnapshot.mjs). Each reading links to the
-- snapshot it read. Read and written by the API's service role only.
--
-- Idempotent: safe to re-run. Apply by hand like every Cloud migration, AFTER
-- 2026_12_01_gtm_audit_readings.sql:
--   supabase db query --linked -f supabase/cloud/migrations/2026_12_02_gtm_audit_snapshots.sql

create table if not exists public.gtm_audit_snapshots (
  id             uuid primary key default gen_random_uuid(),
  workspace_id   uuid not null references public.workspaces(id) on delete cascade,
  taken_at       timestamptz not null default now(),
  -- 'agent_connector' (the user's own agent, records mode). Count mode and CSV come next.
  source         text not null,
  rubric_version text,
  -- { deals, stage_history_rows, companies }
  counts         jsonb not null default '{}'::jsonb,
  -- { as_of, source, deals[], stage_history[], accounts[], icp, caveats }, the shape the rules read.
  snapshot       jsonb not null
);
create index if not exists gtm_audit_snapshots_ws_taken_idx
  on public.gtm_audit_snapshots (workspace_id, taken_at desc);

alter table public.gtm_audit_snapshots enable row level security;
revoke all on public.gtm_audit_snapshots from anon, authenticated;
grant all on public.gtm_audit_snapshots to service_role;

-- The reading points at the snapshot it read (null for a reading of the warehouse).
alter table public.gtm_audit_readings
  add column if not exists snapshot_id uuid references public.gtm_audit_snapshots(id) on delete set null;
