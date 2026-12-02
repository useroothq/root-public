-- Who a call is with decides what is read from it (GET-1147).
--
-- extraction_groups: what a workspace changes in the default groups (@northstar/core relationshipGroups).
-- A row with a default's key holds the items the workspace added to it and, where set, what it
-- switched (categories, insights, about_us; null keeps the default); any other key is a group of
-- the workspace's own (label, description the call read recognises, categories, items).
-- A group of its own is archived, never deleted, so a verdict that names it still reads.
--
-- call_relationships: the read's verdict per call (source_ref). group_key is what the call was read
-- as; read_key is what the model said (they differ when it was unsure); people is each outsider's
-- group. A call already placed keeps its verdict on a re-read. decided_by is 'agent' or, once
-- corrections land, 'person'.
--
-- intel_sections: the agent's own headings over a record's Intel, per account or person.
--
-- Written by the API and the worker (service role). No client access. Idempotent.

begin;

create table if not exists public.extraction_groups (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  key           text not null check (key ~ '^[a-z][a-z0-9_]{1,39}$'),
  label         text,
  description   text,
  categories    text[],
  items         jsonb not null default '[]'::jsonb,
  insights      boolean,
  about_us      boolean,
  ours          boolean,
  archived_at   timestamptz,
  updated_by    uuid references public.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, key)
);

alter table public.extraction_groups enable row level security;

create table if not exists public.call_relationships (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  source_ref    text not null,
  group_key     text not null,
  read_key      text,
  confidence    real,
  why           text,
  unsure        boolean not null default false,
  people        jsonb not null default '[]'::jsonb,   -- each outsider's group, in the extractor's roster order
  contact_ids   text[] not null default '{}',          -- the outsiders' contact ids, in the same order as people
  title         text,
  occurred_at   timestamptz,
  decided_by    text not null default 'agent' check (decided_by in ('agent', 'person')),
  updated_at    timestamptz not null default now(),
  primary key (workspace_id, source_ref)
);

create index if not exists call_relationships_group on public.call_relationships (workspace_id, group_key, occurred_at desc);
-- An account's relationship (its people's latest verdict) is read by contact.
create index if not exists call_relationships_contacts on public.call_relationships using gin (contact_ids);

alter table public.call_relationships enable row level security;

-- intel_sections: the agent's own headings over a record's Intel (one row per account or person).
-- items_key is what they were written from; a new fact makes them stale, to be written again.
create table if not exists public.intel_sections (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  entity_id     uuid not null,
  sections      jsonb not null default '[]'::jsonb,   -- [{ title, ids }]
  items_key     text not null,
  written_at    timestamptz not null default now(),
  primary key (workspace_id, entity_id)
);

alter table public.intel_sections enable row level security;

commit;
