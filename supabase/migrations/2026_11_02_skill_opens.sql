-- GET-1130: each time an agent opens a skill, so an operator can see who uses it.
create table if not exists public.workspace_skill_opens (
  id bigint generated always as identity primary key,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  assignment_id uuid not null,
  user_id uuid not null,
  opened_at timestamptz not null default now()
);
create index if not exists workspace_skill_opens_idx on public.workspace_skill_opens (workspace_id, assignment_id, opened_at desc);
alter table public.workspace_skill_opens enable row level security;
