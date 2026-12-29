-- Estimates are inert. A quote ID becomes the primary key of one confirmed job.
create table if not exists public.history_quotes (
  workspace_id uuid not null,
  user_id uuid not null,
  id uuid not null unique default gen_random_uuid(),
  expires_at timestamptz not null,
  scope jsonb not null,
  estimate jsonb not null,
  primary key (workspace_id, user_id),
  foreign key (workspace_id,user_id) references public.workspace_members(workspace_id,user_id) on delete cascade
);
alter table public.history_quotes enable row level security;
revoke all on public.history_quotes from anon, authenticated;
grant all on public.history_quotes to service_role;
-- Guarded so alphabetical migration runners succeed when import_history.sql runs after this file.
do $$
begin
  if to_regclass('public.relationship_imports') is not null then
    alter table public.relationship_imports alter column status set default 'selected';
    alter table public.relationship_imports add column if not exists connection_ids uuid[];
  end if;
end $$;
