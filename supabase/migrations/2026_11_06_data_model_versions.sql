-- Data model history (GET-1173). Additive and re-runnable, no DO $$ blocks.
--
-- One row per change to a workspace's model: an object, field or link added, changed, archived or
-- restored, from Settings or an agent's data_model call (a scaffold is one row however much it
-- built). `changes` holds each definition it touched, before and after, on the columns that make
-- the model (apps/api/src/lib/modelVersions.mjs TRACKED). Undo writes a new row that names the one
-- it undid in `reverts`; nothing is ever updated or deleted, so the history is the rows themselves.
--
-- Written and read ONLY by the API (service role), which checks membership itself. RLS on, no
-- client policies. A trigger refuses UPDATE and a direct DELETE; a workspace deleted with ON DELETE
-- CASCADE still takes its rows.
begin;

create table if not exists public.data_model_versions (
  id            uuid primary key default gen_random_uuid(),
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  actor_user_id uuid references public.users(id) on delete set null,
  via           text not null check (via in ('settings', 'agent')),
  summary       text not null check (char_length(summary) between 1 and 500),
  note          text check (note is null or char_length(note) <= 2000),
  changes       jsonb not null check (jsonb_typeof(changes) = 'array'),
  reverts       uuid references public.data_model_versions(id) on delete cascade,
  created_at    timestamptz not null default now()
);

create index if not exists data_model_versions_ws_created on public.data_model_versions (workspace_id, created_at desc);
create unique index if not exists data_model_versions_reverts_once on public.data_model_versions (reverts) where reverts is not null;

alter table public.data_model_versions enable row level security;

create or replace function public.data_model_versions_append_only() returns trigger
language plpgsql as $fn$
begin
  if tg_op = 'UPDATE' then
    raise exception 'data_model_versions is append-only';
  end if;
  -- A cascade from the workspace (or from the version an undo names) is the only delete.
  if tg_op = 'DELETE' and pg_trigger_depth() < 2 then
    raise exception 'data_model_versions is append-only';
  end if;
  return old;
end;
$fn$;

drop trigger if exists data_model_versions_append_only on public.data_model_versions;
create trigger data_model_versions_append_only
  before update or delete on public.data_model_versions
  for each row execute function public.data_model_versions_append_only();

revoke update, delete, truncate on public.data_model_versions from service_role, authenticated, anon;

commit;
