-- How a member's other address came to be theirs (GET-1228). member_addresses (2026_11_05, GET-1159)
-- held only addresses someone confirmed as "Me" in Routing. It now also holds a teammate's personal
-- address found by name: the same full name as a member, on a personal mail domain (gmail, gmx, ...).
-- 'manual': someone said so ("Me" in Routing, "This is me" / "This is a teammate" on a contact).
-- 'name_match': found by name, by the team recognition or apps/api/scripts/adoptTeammateAliases.mjs.
--
-- Unapplied. Until it is, the API keeps rows without the column (core recordMemberAddress). Idempotent.

begin;

alter table public.member_addresses
  add column if not exists source text not null default 'manual';

do $$ begin
  alter table public.member_addresses
    add constraint member_addresses_source_check check (source in ('manual', 'name_match'));
exception when duplicate_object then null; end $$;

commit;
