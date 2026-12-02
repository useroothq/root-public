-- Topic pages and topics that keep up (GET-1276).
--
-- Each topic gets a page: where it stands across everyone, what changed lately, what is open. The
-- page is written from the topic's current beliefs and kept in memory_topics.summary; it is stale
-- once a belief on the topic changes after summary_at, and rewritten the next time it is opened.
--
-- memory_topics_pending finds the records with facts no topic covers yet, so the worker's sweep
-- (and the backfill command) can consolidate them without reading every fact in the workspace.
-- Additive and safe to re-run.
begin;

alter table public.memory_topics add column if not exists summary jsonb;
alter table public.memory_topics add column if not exists summary_at timestamptz;

create index if not exists memory_consolidated_claim on public.memory_consolidated (workspace_id, claim_id);

create or replace function public.memory_topics_pending(p_workspace_id uuid, p_since timestamptz, p_limit integer default 50)
returns table (entity_id uuid, pending bigint, newest timestamptz)
language sql stable
set search_path = public
as $$
  select c.entity_id, count(*) as pending, max(coalesce(c.valid_from, c.computed_at)) as newest
  from public.claims c
  where c.workspace_id = p_workspace_id
    and c.property like 'note.%'
    and c.invalid_at is null
    and c.value->'metadata'->>'doc_type' is null
    and coalesce(c.valid_from, c.computed_at) >= p_since
    and not exists (
      select 1 from public.memory_consolidated m
      where m.workspace_id = p_workspace_id and m.scope_key = c.entity_id::text and m.claim_id = c.id
    )
  group by c.entity_id
  order by max(coalesce(c.valid_from, c.computed_at)) desc
  limit p_limit
$$;

revoke all on function public.memory_topics_pending(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.memory_topics_pending(uuid, timestamptz, integer) to service_role;

commit;
