-- A person's relationship, set by hand (GET-1157). The founder's ruling of 2026-11-04: a
-- relationship can be set per person ("Rhea is a teammate", "this partner is a partner"), and it
-- sticks. When nothing is set, the agent's per-call read stays the default.
--
-- contact_relationships: one row per person whose relationship someone set. group_key is an
-- extraction group's key (a default or the workspace's own). Every call the person is on reads them
-- as this; Teammate puts them on our side. Clearing the setting deletes the row.
--
-- call_relationships gains:
--   read_failed          the read errored (credits out, model down): the call was filed as the
--                        fallback group without being read. Shown as "Not read", retried.
--   thin                 the call had nothing to read but a title or an invite.
--   reread_requested_at  a re-read is waiting (a person's relationship changed, or "Retry"). The
--                        worker's routing re-read sweep picks it up and clears it.
--
-- Written by the API and the worker (service role). No client access. Idempotent.

begin;

create table if not exists public.contact_relationships (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  contact_id    uuid not null,
  group_key     text not null check (group_key ~ '^[a-z][a-z0-9_]{1,39}$'),
  set_by        uuid references public.users(id) on delete set null,
  set_at        timestamptz not null default now(),
  note          text,
  primary key (workspace_id, contact_id)
);

alter table public.contact_relationships enable row level security;

alter table public.call_relationships add column if not exists read_failed boolean not null default false;
alter table public.call_relationships add column if not exists thin boolean not null default false;
alter table public.call_relationships add column if not exists reread_requested_at timestamptz;

create index if not exists call_relationships_reread on public.call_relationships (reread_requested_at)
  where reread_requested_at is not null;

commit;
