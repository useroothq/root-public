-- Workflows on the workspace's own records (GET-1212, GET-1213).
--
-- 1. Two new triggers can be saved: "When a record is created" (record_created) and "When a field
--    changes" (record_field_changed). Same list as 2026_10_08_hubspot_field_changed_trigger_kind.sql,
--    plus those two.
-- 2. "When a webhook arrives" (webhook_in) gets its own URL per workflow. The token in it is derived
--    from the server's key, the workspace, the workflow and webhook_token_version, so nothing secret
--    is stored; raising the version (Settings › the workflow › New address) retires the old URL.
-- 3. Every delivery to such a URL is logged, with what it sent and what it made, so a failed one
--    can be retried.
--
-- Additive and safe to run more than once. Nothing here rewrites or drops a row.

begin;

alter table public.agent_routines drop constraint if exists agent_routines_trigger_kind_check;
alter table public.agent_routines add constraint agent_routines_trigger_kind_check
  check (trigger_kind in (
    -- conversations
    'call_ended', 'before_meeting', 'email_received', 'reply_owed', 'thread_quiet',
    -- account signals
    'account_signal',
    'health_changed', 'champion_quiet', 'committee_joined', 'icp_tier_changed',
    'expansion_signal', 'promise_overdue', 'posthog_event',
    -- deals and CRM
    'deal_stage_changed', 'deal_closed_won', 'deal_closed_lost', 'deal_stalled', 'deal_created',
    'hubspot_field_changed',
    -- records (GET-1213)
    'record_created', 'record_field_changed',
    -- other
    'clock', 'webhook_in', 'manual',
    -- legacy
    'call_scored', 'condition'
  ));

alter table public.agent_routines add column if not exists webhook_token_version integer not null default 1;

create table if not exists public.workflow_webhook_deliveries (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  routine_id uuid not null references public.agent_routines(id) on delete cascade,
  received_at timestamptz not null default now(),
  status text not null default 'received' check (status in ('received', 'ok', 'failed')),
  payload jsonb,
  record_id uuid references public.entities(id) on delete set null,
  created boolean,
  run_id uuid references public.agent_routine_runs(id) on delete set null,
  error text,
  attempts integer not null default 1,
  updated_at timestamptz not null default now()
);
create index if not exists workflow_webhook_deliveries_routine
  on public.workflow_webhook_deliveries (routine_id, received_at desc);
create index if not exists workflow_webhook_deliveries_ws
  on public.workflow_webhook_deliveries (workspace_id, received_at desc);

-- The API reads and writes with the service role and checks membership itself.
alter table public.workflow_webhook_deliveries enable row level security;

-- A Wait step (GET-1214) parks a run as status 'waiting' until resume_at: the column and its index
-- came with 2026_09_29_automation_flows.sql, so nothing is needed for it here.

commit;
