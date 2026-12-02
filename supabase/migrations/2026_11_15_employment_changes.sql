-- GET-1359: memory knows when someone leaves or moves.
--
-- entity_affiliations is a dated log of job changes memory heard: a person left a company, joined one,
-- moved from one to another (a 'left' row and a 'joined' row) or changed role there. One row per change
-- per fact, never edited; where a person stands is folded from it at read time per viewer (newest said
-- change wins), so a change from someone's private call stays theirs (visibility/owner_user_id copy the
-- fact's own rule, the same as factVisible).
--
-- Why not relationships.works_at: that link has one row per person and company (a unique key), no
-- source fact and no privacy, and the contacts view, the company_id trigger and CRM sync read it. A
-- private fact must never end a link everyone sees, so this log sits beside it and leaves it alone.
--
-- company_entity_id is set when the name resolved to exactly one company record; company_name and
-- company_key (lower case, no punctuation or legal suffix) always are, so "our own company" and companies
-- not in the workspace yet still work. Additive and safe to re-run.
begin;

create table if not exists public.entity_affiliations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  person_entity_id uuid not null references public.entities(id) on delete cascade,
  company_entity_id uuid references public.entities(id) on delete set null,
  company_name text not null,
  company_key text not null,
  change text not null check (change in ('joined', 'left', 'role')),
  status text not null check (status in ('current', 'former')),
  role text,
  previous_role text,
  said_at timestamptz not null,
  source_claim_id uuid not null,
  source_kind text not null default 'fact' check (source_kind in ('fact', 'note')),
  visibility text not null default 'shared' check (visibility in ('shared', 'personal')),
  owner_user_id uuid,
  archived_at timestamptz,
  created_at timestamptz not null default now(),
  unique (workspace_id, source_claim_id, person_entity_id, company_key, change)
);

create index if not exists entity_affiliations_person on public.entity_affiliations (workspace_id, person_entity_id, said_at desc) where archived_at is null;
create index if not exists entity_affiliations_company on public.entity_affiliations (workspace_id, company_entity_id) where archived_at is null;
create index if not exists entity_affiliations_company_key on public.entity_affiliations (workspace_id, company_key) where archived_at is null;

comment on table public.entity_affiliations is 'GET-1359: dated job changes memory heard (left, joined, moved, changed role), one row per change per fact; current state is folded per viewer.';

-- The API and worker read and write with the service role and apply the Permissions rules themselves.
alter table public.entity_affiliations enable row level security;

commit;
