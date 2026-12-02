-- A call shared with a teammate (GET-1123). One row per recording the sharer could read, so the grant
-- never reaches a recording folded into the call that they couldn't. `meeting_ref` is the recording's
-- source_ref.
--
-- Written by the API (service role). No client access. Idempotent.

begin;

create table if not exists public.meeting_shares (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  meeting_ref   text not null,
  user_id       uuid not null references public.users(id) on delete cascade,
  shared_by     uuid references public.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  primary key (workspace_id, meeting_ref, user_id)
);

create index if not exists meeting_shares_user on public.meeting_shares (workspace_id, user_id);

alter table public.meeting_shares enable row level security;

commit;
