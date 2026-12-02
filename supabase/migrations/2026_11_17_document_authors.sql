-- Created by for pages and reports a workflow wrote (GET-1386). Artifacts > Pages showed Created by
-- blank: the list never read documents.author_user_id, and a workflow wrote its pages with no author.
-- From now on a workflow's page is its owner's (claimDocumentAuthor). This fills the ones already
-- written, ONLY where the author is certain: a document a workflow run wrote (the run's document, or a
-- step's document in its step log) belongs to that workflow's owner. Everything else stays blank.
-- Data only, no schema change. Sets author_user_id only where it is empty. Safe to re-run.
begin;

with written as (
  select r.workspace_id, r.document_id as document_id, a.user_id
    from public.agent_routine_runs r
    join public.agent_routines a on a.id = r.routine_id and a.workspace_id = r.workspace_id
   where r.document_id is not null and a.user_id is not null
  union
  select r.workspace_id, (s.value->>'document_id')::uuid, a.user_id
    from public.agent_routine_runs r
    join public.agent_routines a on a.id = r.routine_id and a.workspace_id = r.workspace_id
    cross join lateral jsonb_array_elements(case when jsonb_typeof(r.step_log) = 'array' then r.step_log else '[]'::jsonb end) s
   where a.user_id is not null
     and s.value->>'document_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
),
-- One owner per document: a page two workflows wrote has no certain author, so it stays blank.
certain as (
  select workspace_id, document_id, min(user_id::text)::uuid as user_id
    from written group by workspace_id, document_id having count(distinct user_id) = 1
)
update public.documents d
   set author_user_id = c.user_id
  from certain c
 where d.id = c.document_id and d.workspace_id = c.workspace_id and d.author_user_id is null;

commit;
