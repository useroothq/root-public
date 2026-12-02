-- Saved views (GET-1167): a records page's layout, filters, sorts, grouping and columns, kept under a
-- name, like Twenty's and Day AI's views. A workspace view is everyone's; a private one is its owner's.
-- Archived, never deleted. Additive and safe to re-run.
begin;

create table if not exists public.saved_views (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  object text not null,
  name text not null check (char_length(name) between 1 and 80),
  icon text,
  visibility text not null default 'workspace' check (visibility in ('workspace', 'private')),
  owner_user_id uuid references public.users(id) on delete set null,
  config jsonb not null default '{}'::jsonb,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  updated_by uuid references public.users(id) on delete set null,
  archived_at timestamptz
);
create index if not exists saved_views_ws_object on public.saved_views (workspace_id, object) where archived_at is null;

-- The API reads and writes with the service role and checks membership itself.
alter table public.saved_views enable row level security;

commit;
