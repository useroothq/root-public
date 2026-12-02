-- A teammate's own Slack DMs as ingestion sources (GET-985).
--
-- A channel source is shared: an admin chose it, the bot reads it, everyone sees it. A DM source
-- belongs to one member: their personal Slack connection reads it with their own token, only DMs
-- with a person resolved as a customer get one, and its raw messages are private to that member.
-- Removing the personal connection removes its sources and their unread inbox; what was already
-- learned stays, like a disconnected mailbox. Idempotent.

begin;

alter table public.slack_ingestion_sources
  add column if not exists owner_user_id uuid references public.users(id) on delete cascade,
  add column if not exists connection_id uuid references public.workflow_provider_connections(id) on delete cascade;

alter table public.slack_ingestion_sources drop constraint if exists slack_ingestion_sources_channel_visibility_check;
alter table public.slack_ingestion_sources add constraint slack_ingestion_sources_channel_visibility_check
  check (channel_visibility in ('public', 'private', 'dm'));

-- A DM is always somebody's, read through their own connection.
alter table public.slack_ingestion_sources drop constraint if exists slack_ingestion_sources_dm_owned;
alter table public.slack_ingestion_sources add constraint slack_ingestion_sources_dm_owned
  check (channel_visibility <> 'dm' or (owner_user_id is not null and connection_id is not null));

create index if not exists slack_ingestion_sources_connection on public.slack_ingestion_sources (connection_id)
  where connection_id is not null;

commit;
