-- Monitor workflows (GET-1261): a trigger that watches a source outside (Reddit first) on a cadence.
--
-- 1. "When a monitor finds something" (monitor) can be saved. Same list as
--    2026_11_08_workflows_on_records.sql, plus monitor.
-- 2. monitor_state: the monitor's cursor (the newest post its last pass saw), when it last ran, what
--    it found and the last error, so the editor can say "Reddit is not connected" instead of nothing.
--    Its slot is next_run_at, like a clock workflow; its settings are trigger_config.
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
    -- the world outside (GET-1261)
    'monitor',
    -- other
    'clock', 'webhook_in', 'manual',
    -- legacy
    'call_scored', 'condition'
  ));

alter table public.agent_routines add column if not exists monitor_state jsonb not null default '{}'::jsonb;

commit;
