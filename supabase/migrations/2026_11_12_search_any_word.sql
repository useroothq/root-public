-- Keyword search where any word counts (GET-1272 follow-up). websearch_to_tsquery joins words with
-- AND, so "where should we transition Northstar into" needed both 'transition' and 'Northstar' in one
-- passage, and a call that discussed Northstar in other words matched nothing. Words now join with
-- OR; a passage holding more of them still ranks higher (ts_rank), quoted phrases ("a b") and
-- exclusions (-word) keep their meaning. Additive and safe to re-run.
begin;

-- A query with an exclusion (-word) keeps every word required: "pricing -hubspot onboarding" must not
-- turn into "(pricing and not hubspot) or onboarding".
create or replace function public.any_word_tsquery(p_query text) returns tsquery
language sql immutable
as $$
  select case
    when q::text = '' or position('!' in q::text) > 0 then q
    else replace(q::text, ' & ', ' | ')::tsquery
  end
  from (select websearch_to_tsquery('english', p_query) as q) w;
$$;

create or replace function public.search_conversation_passages_fts(
  p_workspace_id uuid, p_query text, p_refs text[] default null, p_limit integer default 40
) returns table (id uuid, ref text, ordinal integer, speakers text[], line_from integer, line_to integer, char_offset integer, content text, score real)
language sql stable
as $$
  select p.id, p.ref, p.ordinal, p.speakers, p.line_from, p.line_to, p.char_offset, p.content,
         ts_rank(p.content_tsv, public.any_word_tsquery(p_query)) as score
  from public.conversation_passages p
  where p.workspace_id = p_workspace_id
    and (p_refs is null or p.ref = any (p_refs))
    and p.content_tsv @@ public.any_word_tsquery(p_query)
  order by score desc
  limit p_limit;
$$;

create or replace function public.search_conversation_cards_fts(
  p_workspace_id uuid, p_query text, p_refs text[] default null, p_limit integer default 40
) returns table (ref text, score real)
language sql stable
as $$
  select c.ref, ts_rank(c.summary_tsv, public.any_word_tsquery(p_query)) as score
  from public.conversations c
  where c.workspace_id = p_workspace_id
    and (p_refs is null or c.ref = any (p_refs))
    and c.summary_tsv @@ public.any_word_tsquery(p_query)
  order by score desc
  limit p_limit;
$$;

commit;
