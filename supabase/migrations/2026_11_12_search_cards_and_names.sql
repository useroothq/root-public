-- Search that answers "where are we now" (GET-1272 follow-up).
--
-- 1. A card's summary is searchable (full-text + embedding): a call whose summary is about the
--    question is found even when no single passage of it says so in so many words.
-- 2. Name corrections per workspace: what a transcript heard ("OpenNoose", "GrowthBot") and what was
--    meant ("Northstar", "GrokBot"). Search tries every spelling of a name it is asked about.
-- Recency is applied in code (core/services/passageSearch.mjs). Additive and safe to re-run.
begin;

alter table public.conversations add column if not exists summary_tsv tsvector
  generated always as (to_tsvector('english', coalesce(title, '') || ' ' || coalesce(summary, '') || ' ' || coalesce(next_step, ''))) stored;
alter table public.conversations add column if not exists summary_embedding vector(1536);
create index if not exists conversations_summary_tsv on public.conversations using gin (summary_tsv);

create table if not exists public.name_corrections (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  heard text not null,          -- as a transcript wrote it
  means text not null,          -- what was said
  created_by uuid,
  created_at timestamptz not null default now(),
  primary key (workspace_id, heard)
);
alter table public.name_corrections enable row level security;
comment on table public.name_corrections is
  'GET-1272: names a transcript misheard (heard) and what was meant (means). Search tries every spelling.';

-- Card summaries by words, newest-agnostic (recency is weighed in code).
create or replace function public.search_conversation_cards_fts(
  p_workspace_id uuid, p_query text, p_refs text[] default null, p_limit integer default 40
) returns table (ref text, score real)
language sql stable
as $$
  select c.ref, ts_rank(c.summary_tsv, websearch_to_tsquery('english', p_query)) as score
  from public.conversations c
  where c.workspace_id = p_workspace_id
    and (p_refs is null or c.ref = any (p_refs))
    and c.summary_tsv @@ websearch_to_tsquery('english', p_query)
  order by score desc
  limit p_limit;
$$;

-- Card summaries by meaning.
create or replace function public.search_conversation_cards(
  p_workspace_id uuid, p_embedding vector, p_refs text[] default null, p_limit integer default 40, p_threshold double precision default 0.45
) returns table (ref text, score double precision)
language sql stable
as $$
  select * from (
    select c.ref, 1 - (c.summary_embedding <=> p_embedding) as score
    from public.conversations c
    where c.workspace_id = p_workspace_id
      and (p_refs is null or c.ref = any (p_refs))
      and c.summary_embedding is not null
    order by c.summary_embedding <=> p_embedding
    limit p_limit
  ) near
  where near.score >= p_threshold;
$$;

commit;
