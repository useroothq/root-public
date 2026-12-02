-- Apps a workspace installs from Settings › Apps (GET-1162). Insights is the first: it spends model
-- tokens on every conversation, so it is off until an admin installs it. No row, or a row with
-- installed_at null, means not installed. Self-host ignores this table (every app is on).
-- Read by packages/core/src/apps/workspaceApps.mjs (worker and API), written by /api/apps.
begin;

create table if not exists public.workspace_apps (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  app_id       text not null,
  installed_at timestamptz,
  installed_by uuid references public.users(id) on delete set null,
  config       jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now(),
  primary key (workspace_id, app_id)
);

alter table public.workspace_apps enable row level security;

commit;
