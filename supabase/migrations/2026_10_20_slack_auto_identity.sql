-- Existing manually confirmed sources retain their original identity behavior.
alter table public.slack_ingestion_sources add column identity_mode text not null default 'manual'
  check (identity_mode in ('manual', 'auto'));
create table public.slack_identity_resolutions (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  slack_team_id text not null,
  slack_user_id text not null,
  entity_id uuid references public.entities(id) on delete set null,
  status text not null check (status in ('internal', 'external', 'unknown')),
  reason text not null,
  details jsonb not null default '{}'::jsonb,
  checked_at timestamptz not null default now(),
  primary key (workspace_id, slack_team_id, slack_user_id)
);
create index slack_identity_review on public.slack_identity_resolutions(workspace_id, status);
alter table public.slack_identity_resolutions enable row level security;
revoke all on public.slack_identity_resolutions from anon, authenticated;
grant all on public.slack_identity_resolutions to service_role;
