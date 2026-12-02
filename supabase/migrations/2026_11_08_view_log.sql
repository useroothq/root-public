-- The Views log (GET-1220): who opened which record, page or document, when, and from where.
--
-- One row per view, written by the API (apps/api/src/lib/viewLog.mjs) after a successful detail
-- read: a company, person, deal or custom record opened in the app, through the API, through MCP
-- or by the in-app agent; a document, a brain page or a call transcript read. Batched and
-- fire-and-forget: a missing table or a failed insert never fails the read.
--
-- Less noise: the same actor opening the same thing from the same place within 10 minutes is one
-- row. A list read is one row with list_count and no target_id. An agent call writes at most 25.
--
-- Privacy: ids and kinds only. No names, titles, search terms or content: names are looked up
-- when the Views tab reads, so a teammate's personal record (GET-1143) reads as "a private record"
-- there. `ip_prefix` is the first two IPv4 octets or three IPv6 groups, never the full address.
--
-- Who reads it: owners and admins, through GET /api/usage/views (the API checks the role). No
-- member policy here on purpose: nothing but the service role reads or writes this table.
--
-- Retention: 180 days. prune_view_log() deletes older rows in bounded batches; the worker calls it
-- once a day (apps/worker/src/workers/viewLogRetention.mjs).
--
-- Additive: one new table, two indexes, one function. Nothing existing is altered. Safe to re-run.
-- Applied by hand, like the other 2026_11 migrations.

create table if not exists public.view_log (
  id            bigint generated always as identity primary key,
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  at            timestamptz not null default now(),
  -- person: signed in to the app. api_key: a person's key. workspace_key: a key with no person.
  -- agent: the in-app agent, for actor_user_id. oauth_app: a connected app's token.
  actor_kind    text not null check (actor_kind in ('person', 'api_key', 'workspace_key', 'agent', 'oauth_app')),
  -- No foreign keys on the two ids: a removed seat or a deleted key keeps its history.
  actor_user_id uuid,
  api_key_id    uuid,
  surface       text not null check (surface in ('app', 'api', 'mcp', 'agent')),
  -- company | person | deal | document | page | meeting | record:<object key>
  target_kind   text not null check (
    target_kind in ('company', 'person', 'deal', 'document', 'page', 'meeting')
    or target_kind ~ '^record:[a-z][a-z0-9_]{0,62}$'
  ),
  -- An entity or document id, a brain page as <slug>/<path>, a call's source ref. Null for a list.
  target_id     text,
  -- The route pattern ("/v2/accounts/:id") or the agent tool ("agent:get_account"), never the path.
  route         text,
  ip_prefix     text,
  -- A list read: how many records it returned.
  list_count    int,
  constraint view_log_target_or_list check (target_id is not null or list_count is not null)
);
comment on table public.view_log is
  'Who opened which record, page or document (GET-1220). Owners and admins read it through the API. 180-day retention.';

create index if not exists view_log_ws_at     on public.view_log (workspace_id, at desc, id desc);
create index if not exists view_log_ws_target on public.view_log (workspace_id, target_id, at desc) where target_id is not null;

alter table public.view_log enable row level security;

drop policy if exists "Service role full access to view_log" on public.view_log;
create policy "Service role full access to view_log" on public.view_log
  to service_role using (true) with check (true);

-- Retention. Deletes rows older than p_retain_days, at most p_batch per call, and returns how many
-- it deleted; the worker calls it until it returns less than a full batch.
create or replace function public.prune_view_log(
  p_retain_days int default 180, p_batch int default 20000
) returns int
language plpgsql as $$
declare n int;
begin
  delete from public.view_log
   where id in (
     select id from public.view_log
      where at < now() - make_interval(days => greatest(p_retain_days, 1))
      limit greatest(p_batch, 1)
   );
  get diagnostics n = row_count;
  return n;
end;
$$;

revoke all on function public.prune_view_log(int, int) from public, anon, authenticated;
grant execute on function public.prune_view_log(int, int) to service_role;
