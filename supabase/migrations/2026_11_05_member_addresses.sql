-- A member's other addresses (GET-1159). A member's login and connected mailboxes were the only
-- addresses that counted as them, so a second, personal address read as an outside person: the
-- founder's own contact sat in Routing as a prospect. Choosing "Me" on that person in Routing
-- writes the address here, and getInternalIdentities reads it beside logins and mailboxes, so every
-- "is this one of ours" check counts it. contact_id is the record the address was confirmed from.
--
-- Written by the API (service role). No client access. Idempotent.

begin;

create table if not exists public.member_addresses (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  user_id       uuid not null references public.users(id) on delete cascade,
  email         text not null check (email = lower(email) and position('@' in email) > 1),
  contact_id    uuid,
  set_by        uuid references public.users(id) on delete set null,
  set_at        timestamptz not null default now(),
  primary key (workspace_id, email)
);

create index if not exists member_addresses_user on public.member_addresses (workspace_id, user_id);
create index if not exists member_addresses_contact on public.member_addresses (workspace_id, contact_id);

alter table public.member_addresses enable row level security;

commit;
