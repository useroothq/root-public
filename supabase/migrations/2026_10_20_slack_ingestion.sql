-- Opt-in public-channel extraction. Raw messages are service-only; source setup is
-- administered through the API. No existing Slack installation is enabled by migration.
create table public.slack_ingestion_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  slack_team_id text not null,
  slack_channel_id text not null,
  external_authors jsonb not null default '{}'::jsonb check (jsonb_typeof(external_authors) = 'object'),
  enabled boolean not null default false,
  enabled_at timestamptz not null default now(),
  created_by uuid references public.users(id),
  created_at timestamptz not null default now(),
  unique(workspace_id, slack_team_id, slack_channel_id)
);
create table public.slack_ingestion_messages (
  id uuid primary key default gen_random_uuid(),
  source_id uuid not null references public.slack_ingestion_sources(id) on delete cascade,
  slack_ts text not null,
  conversation_id text not null,
  author_id text,
  body text not null default '',
  deleted boolean not null default false,
  event_version numeric not null,
  occurred_at timestamptz not null,
  received_at timestamptz not null default now(),
  unique(source_id, slack_ts)
);
create index slack_ingestion_conversation on public.slack_ingestion_messages(source_id, conversation_id);
create table public.slack_ingestion_reads (
  source_id uuid not null references public.slack_ingestion_sources(id) on delete cascade,
  conversation_id text not null,
  fingerprint text,
  status text not null default 'pending' check(status in ('pending', 'processing', 'complete', 'failed')),
  lease_until timestamptz,
  processed_at timestamptz,
  last_error text,
  primary key(source_id, conversation_id)
);
alter table public.slack_ingestion_sources enable row level security;
alter table public.slack_ingestion_messages enable row level security;
alter table public.slack_ingestion_reads enable row level security;
revoke all on public.slack_ingestion_sources, public.slack_ingestion_messages, public.slack_ingestion_reads from anon, authenticated;
grant all on public.slack_ingestion_sources, public.slack_ingestion_messages, public.slack_ingestion_reads to service_role;

-- Slack may retry or reorder events. Preserve the newest edit/delete, not the last delivery.
create function public.receive_slack_ingestion_message(
  p_source_id uuid, p_ts text, p_conversation_id text, p_author_id text,
  p_body text, p_deleted boolean, p_version numeric, p_occurred_at timestamptz
) returns void language sql security invoker set search_path = public as $$
  insert into public.slack_ingestion_messages(source_id, slack_ts, conversation_id, author_id, body, deleted, event_version, occurred_at)
  values(p_source_id, p_ts, p_conversation_id, p_author_id, p_body, p_deleted, p_version, p_occurred_at)
  on conflict(source_id, slack_ts) do update set
    author_id = excluded.author_id, body = excluded.body, deleted = excluded.deleted,
    event_version = excluded.event_version, received_at = now()
  where excluded.event_version > slack_ingestion_messages.event_version;
$$;
revoke all on function public.receive_slack_ingestion_message(uuid,text,text,text,text,boolean,numeric,timestamptz) from public, anon, authenticated;
grant execute on function public.receive_slack_ingestion_message(uuid,text,text,text,text,boolean,numeric,timestamptz) to service_role;
