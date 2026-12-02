-- Passages of a conversation (GET-1272): a call's transcript (and its notes) cut into passages that
-- keep their speakers, line range and character offset, each full-text indexed and embedded, so an
-- agent can find a sentence deep in a call and then read around it (conversations, ref + offset).
-- Search was over summaries and the first 8,000 characters of a document only.
--
-- These are the words themselves: every read goes through the Raw data rule before anything is
-- returned (core/services/passageSearch.mjs). Rebuilt from the notes whenever a call is read.
-- Additive and safe to re-run.
begin;

create table if not exists public.conversation_passages (
  id           uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  ref          text not null,
  ordinal      integer not null,
  speakers     text[] not null default '{}',
  line_from    integer not null,
  line_to      integer not null,
  char_offset  integer not null,
  content      text not null,
  content_tsv  tsvector generated always as (to_tsvector('english', coalesce(content, ''))) stored,
  embedding    vector(1536),
  created_at   timestamptz not null default now(),
  unique (workspace_id, ref, ordinal)
);
create index if not exists conversation_passages_ref on public.conversation_passages (workspace_id, ref);
create index if not exists conversation_passages_tsv on public.conversation_passages using gin (content_tsv);
alter table public.conversation_passages enable row level security;

comment on table public.conversation_passages is
  'GET-1272: a conversation''s words in passages (speakers, lines, offset), full-text and embedded. Raw: served only through the Raw data rule.';

-- Full-text passages, optionally within a set of refs (the card filters).
create or replace function public.search_conversation_passages_fts(
  p_workspace_id uuid, p_query text, p_refs text[] default null, p_limit integer default 40
) returns table (id uuid, ref text, ordinal integer, speakers text[], line_from integer, line_to integer, char_offset integer, content text, score real)
language sql stable
as $$
  select p.id, p.ref, p.ordinal, p.speakers, p.line_from, p.line_to, p.char_offset, p.content,
         ts_rank(p.content_tsv, websearch_to_tsquery('english', p_query)) as score
  from public.conversation_passages p
  where p.workspace_id = p_workspace_id
    and (p_refs is null or p.ref = any (p_refs))
    and p.content_tsv @@ websearch_to_tsquery('english', p_query)
  order by score desc
  limit p_limit;
$$;

-- Nearest passages by meaning. Ordered by distance with a limit so the HNSW index serves it; the
-- similarity floor is applied after (a floor in the WHERE stops the index). 0.45 for
-- text-embedding-3-small: lower lets almost every passage through as a "match".
create index if not exists conversation_passages_embedding on public.conversation_passages
  using hnsw (embedding vector_cosine_ops);

create or replace function public.search_conversation_passages(
  p_workspace_id uuid, p_embedding vector, p_refs text[] default null, p_limit integer default 40, p_threshold double precision default 0.45
) returns table (id uuid, ref text, ordinal integer, speakers text[], line_from integer, line_to integer, char_offset integer, content text, score double precision)
language sql stable
as $$
  select * from (
    select p.id, p.ref, p.ordinal, p.speakers, p.line_from, p.line_to, p.char_offset, p.content,
           1 - (p.embedding <=> p_embedding) as score
    from public.conversation_passages p
    where p.workspace_id = p_workspace_id
      and (p_refs is null or p.ref = any (p_refs))
      and p.embedding is not null
    order by p.embedding <=> p_embedding
    limit p_limit
  ) near
  where near.score >= p_threshold;
$$;

-- A conversation's passages, replaced in one transaction under a per-conversation lock, so a reader
-- never sees a half-written call and two writers (a re-read and a backfill) can't collide.
create or replace function public.replace_conversation_passages(p_workspace_id uuid, p_ref text, p_rows jsonb)
returns integer
language plpgsql
as $$
declare n integer;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_workspace_id::text || '|' || p_ref, 0));
  delete from public.conversation_passages where workspace_id = p_workspace_id and ref = p_ref;
  insert into public.conversation_passages (workspace_id, ref, ordinal, speakers, line_from, line_to, char_offset, content, embedding)
  select p_workspace_id, p_ref, (r->>'ordinal')::int,
         coalesce(array(select jsonb_array_elements_text(r->'speakers')), '{}'),
         (r->>'line_from')::int, (r->>'line_to')::int, (r->>'char_offset')::int, r->>'content',
         case when r->'embedding' is null or r->'embedding' = 'null'::jsonb then null else (r->>'embedding')::vector end
  from jsonb_array_elements(coalesce(p_rows, '[]'::jsonb)) r;
  get diagnostics n = row_count;
  return n;
end;
$$;

commit;
