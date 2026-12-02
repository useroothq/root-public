-- The meeting bot as an app (GET-1161): installed from Settings › Apps, configured there.
--
-- installed_at  — when an admin installed it. A workspace that had the bot on before Apps counts as
--                 installed (backfilled below, and read that way by meetingBotStore.settings).
-- config        — the workspace's bot settings, cleaned by botConfig() in packages/core: bot_name,
--                 send_notice, notice, noone_joined_timeout, waiting_room_timeout, everyone_left_timeout.
--                 Sent to Recall on every Create Bot. Empty means the defaults.
begin;

alter table public.meeting_bot_settings
  add column if not exists installed_at timestamptz,
  add column if not exists installed_by uuid references public.users(id) on delete set null,
  add column if not exists config jsonb not null default '{}'::jsonb;

update public.meeting_bot_settings set installed_at = updated_at where enabled and installed_at is null;

commit;
