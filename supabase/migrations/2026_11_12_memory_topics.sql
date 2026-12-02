-- Topics and consolidated memory (GET-1275).
--
-- A fact says one thing heard on one day. What we talk about with someone spans many calls: the
-- product, their pitches, the website, positioning. Two layers sit on top of the facts (claims
-- note.*), both derived and rebuildable:
--
--   memory_topics          the workspace's topics, grown by the reader: a fact joins an existing
--                          topic when one fits and names a new one when none does. No fixed list.
--   fact_topics            which topic(s) each fact is about (one or two).
--   memory_beliefs         per topic and per record (scope_entity_id; null = the whole workspace):
--                          one consolidated statement of where something stands, the facts behind
--                          it and how many. Modelled on Hindsight's observations (MIT).
--   memory_belief_history  the text a belief had before each change, so "positioning v1 → v2 →
--                          pivot" stays readable. Never pruned here.
--   memory_consolidated    which facts each scope has already read, so a rebuild reads only new ones.
--
-- Additive and safe to re-run.
begin;

create table if not exists public.memory_topics (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  description text,
  aliases text[] not null default '{}',
  fact_count integer not null default 0,
  last_said_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists memory_topics_name on public.memory_topics (workspace_id, lower(name));
create index if not exists memory_topics_aliases on public.memory_topics using gin (aliases);

create table if not exists public.fact_topics (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  claim_id uuid not null,
  topic_id uuid not null references public.memory_topics(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (claim_id, topic_id)
);
create index if not exists fact_topics_topic on public.fact_topics (workspace_id, topic_id);

create table if not exists public.memory_beliefs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  topic_id uuid not null references public.memory_topics(id) on delete cascade,
  scope_entity_id uuid,
  text text not null,
  source_claim_ids uuid[] not null default '{}',
  proof_count integer not null default 0,
  first_said_at timestamptz,
  last_said_at timestamptz,
  status text not null default 'current' check (status in ('current', 'merged')),
  merged_into uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists memory_beliefs_scope on public.memory_beliefs (workspace_id, scope_entity_id, topic_id) where status = 'current';
create index if not exists memory_beliefs_topic on public.memory_beliefs (workspace_id, topic_id) where status = 'current';

create table if not exists public.memory_belief_history (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  belief_id uuid not null references public.memory_beliefs(id) on delete cascade,
  text text not null,
  last_said_at timestamptz,
  reason text,
  source_claim_ids uuid[] not null default '{}',
  changed_at timestamptz not null default now()
);
create index if not exists memory_belief_history_belief on public.memory_belief_history (belief_id, changed_at desc);

create table if not exists public.memory_consolidated (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  scope_key text not null,                           -- the record's id, or 'workspace'
  claim_id uuid not null,
  done_at timestamptz not null default now(),
  primary key (workspace_id, scope_key, claim_id)
);

comment on table public.memory_topics is 'GET-1275: a workspace''s topics, grown by the reader (join an existing one or name a new one).';
comment on table public.memory_beliefs is 'GET-1275: where a topic stands for a record (or the workspace), consolidated from facts, with history.';

-- The API and worker read and write with the service role and apply the Permissions rules
-- themselves. No policies: no client reads these tables directly.
alter table public.memory_topics enable row level security;
alter table public.fact_topics enable row level security;
alter table public.memory_beliefs enable row level security;
alter table public.memory_belief_history enable row level security;
alter table public.memory_consolidated enable row level security;

commit;
