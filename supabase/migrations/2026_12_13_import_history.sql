create table if not exists public.import_history_settings (
 workspace_id uuid primary key references public.workspaces(id) on delete cascade,
 mail boolean not null default true,
 calendar boolean not null default true,
 meetings boolean not null default true,
 communication boolean not null default true,
 scheduling boolean not null default true,
 read_from date
);
create table if not exists public.relationship_imports (
 workspace_id uuid not null,
 user_id uuid not null,
 requested_at timestamptz not null default now(),
 status text not null default 'pending',
 updated_at timestamptz not null default now(),
 contacts integer not null default 0,
 meetings integer not null default 0,
 primary key (workspace_id,user_id),
 foreign key (workspace_id,user_id) references public.workspace_members(workspace_id,user_id) on delete cascade
);
alter table public.import_history_settings enable row level security;
alter table public.relationship_imports enable row level security;
revoke all on public.import_history_settings, public.relationship_imports from anon, authenticated;
grant all on public.import_history_settings, public.relationship_imports to service_role;
alter table public.relationship_imports alter column status set default 'selected';
alter table public.relationship_imports add column if not exists connection_ids uuid[];
