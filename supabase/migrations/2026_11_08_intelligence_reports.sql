-- The Intelligence report (GET-1199): what a person's own backfill (`nous backfill`, their inbox and
-- notes, on their own model plan) found, as one private document. One per backfill job.
--
-- Private to its owner: it comes from their own inbox. Not a Wiki document, because Wiki documents
-- are the workspace's and an admin reads every one; the API serves a report only to owner_user_id.
-- `data` is the whole report (sections, links, the Summary and Recommended actions); written_by
-- says whether those two came from code ('rules') or the person's model ('model').
-- Additive and safe to re-run.
begin;

create table if not exists public.intelligence_reports (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  owner_user_id uuid not null,
  job_id uuid not null,
  data jsonb not null default '{}'::jsonb,
  written_by text not null default 'rules' check (written_by in ('rules', 'model')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  seen_at timestamptz,
  unique (workspace_id, owner_user_id, job_id)
);
create index if not exists intelligence_reports_owner on public.intelligence_reports (workspace_id, owner_user_id, created_at desc);

comment on table public.intelligence_reports is
  'GET-1199: a person''s private Intelligence report after their own-plan backfill. Served only to owner_user_id.';

-- The API reads and writes with the service role and checks the owner itself. No policies: no
-- client reads this table directly.
alter table public.intelligence_reports enable row level security;

commit;
