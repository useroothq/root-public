-- The conversation card (GET-1270): one row per call, email thread or Slack conversation, keyed by
-- its ref (source://<tool>/<id>). Until now a call was spread over one observation and one notes
-- document per attendee plus an engine_v2_runs row; an agent had nothing it could list and filter.
--
-- The card is derived and rebuildable: engine v2 writes it after reading a call (our own short
-- summary, its facets and topics), and a failed read writes it as 'failed' so the call is not lost.
-- What was SAID stays in the transcript: the summary follows the Raw data setting when served,
-- like the transcript (GET-1269). Facts and tasks are found by ref, not copied here.
--
-- Topics resolve at read time against conversation_tags, the workspace's vocabulary: a reader may
-- propose any topic; it is a candidate until it recurs (or someone approves it), and an alias maps
-- a near-duplicate onto an existing tag. Promoting a tag needs no rewrite of older cards.
-- Additive and safe to re-run.
begin;

create table if not exists public.conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  ref text not null,
  kind text not null default 'call' check (kind in ('call', 'email_thread', 'slack')),
  tool text not null,
  title text,
  occurred_at timestamptz,
  participants jsonb not null default '[]'::jsonb,   -- [{ entity_id, name, side: 'us' | 'them' }]
  account_id uuid,
  call_type text,                                    -- engine v2's frame type (prospect_discovery, partner_planning, …)
  relationship text,                                 -- the call's route (prospect, customer, partner, network, internal)
  summary text,                                      -- ours, two or three sentences, the same style for every tool
  next_step text,
  facets text[] not null default '{}',               -- fixed: section:pains, signal:pain, competitor:<name>, call:<type>
  topics text[] not null default '{}',               -- normalised; active or candidate per conversation_tags
  read_status text not null default 'unread' check (read_status in ('read', 'failed', 'unread')),
  read_error text,
  owner_user_id uuid,
  read_at timestamptz,
  updated_at timestamptz not null default now(),
  unique (workspace_id, ref)
);
create index if not exists conversations_account on public.conversations (workspace_id, account_id, occurred_at desc);
create index if not exists conversations_recent on public.conversations (workspace_id, occurred_at desc);
create index if not exists conversations_topics on public.conversations using gin (topics);
create index if not exists conversations_facets on public.conversations using gin (facets);

create table if not exists public.conversation_tags (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  tag text not null,
  status text not null default 'candidate' check (status in ('candidate', 'active', 'retired')),
  aliases text[] not null default '{}',
  conversations integer not null default 0,          -- how many conversations carry it
  origin text not null default 'reader' check (origin in ('reader', 'seed', 'person')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  primary key (workspace_id, tag)
);
create index if not exists conversation_tags_aliases on public.conversation_tags using gin (aliases);

comment on table public.conversations is
  'GET-1270: one card per conversation (call, email thread, Slack), keyed by ref. Derived from the engine v2 read; summary follows the Raw data setting.';
comment on table public.conversation_tags is
  'GET-1270: a workspace''s topic vocabulary. Candidates are promoted when they recur or are approved; aliases fold near-duplicates.';

-- The API and worker read and write with the service role and apply the Permissions rules
-- themselves. No policies: no client reads these tables directly.
alter table public.conversations enable row level security;
alter table public.conversation_tags enable row level security;

commit;
