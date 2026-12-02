-- GET-1400: the GTM Brain. What the company knows about its market, buyers and message, kept as
-- sections of items (Market profile, Personas, Message pillars, Objections, Competitors, Signals,
-- Keywords, Voice), each item with its evidence and its versions. Changes from research, from
-- customer memory or from an agent arrive as PROPOSALS a person (or their agent) accepts or
-- dismisses; nothing is rewritten silently.
--
--   brain_items          one item: section, key, title, body (markdown), fields, evidence, version.
--                        An item can mirror a source that stays the source of truth: the ICP
--                        (foundations, kind icp), the Company page and the competitor pages
--                        (workspace_context_files). Those carry link_kind/link_id; edits write through.
--   brain_item_versions  every saved version of an item, newest last. Never edited.
--   brain_proposals      a suggested change: a new item, or an update to one, with its evidence and
--                        why. One open proposal per (workspace, section, key): a newer one merges in.
--
-- The API and worker read and write with the service role and check membership and roles
-- themselves (packages/core/src/policy/actions.mjs, tool `brain`). Additive and safe to re-run.
begin;

create table if not exists public.brain_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  section text not null,
  key text not null,
  title text not null,
  body text not null default '',
  fields jsonb not null default '{}'::jsonb,
  evidence jsonb not null default '{}'::jsonb,
  status text not null default 'live',
  version integer not null default 1,
  origin text,
  link_kind text,
  link_id text,
  source_updated_at timestamptz,
  position integer,
  created_by uuid,
  updated_by uuid,
  updated_by_kind text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
do $$ begin
  alter table public.brain_items add constraint brain_items_status_check check (status in ('live', 'archived'));
exception when duplicate_object then null; end $$;
create unique index if not exists brain_items_key on public.brain_items (workspace_id, section, key);
create index if not exists brain_items_section on public.brain_items (workspace_id, section, status);
create unique index if not exists brain_items_link on public.brain_items (workspace_id, link_kind, link_id) where link_kind is not null;

create table if not exists public.brain_item_versions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  item_id uuid not null references public.brain_items(id) on delete cascade,
  version integer not null,
  title text not null,
  body text not null default '',
  fields jsonb not null default '{}'::jsonb,
  evidence jsonb not null default '{}'::jsonb,
  note text,
  proposal_id uuid,
  changed_by uuid,
  changed_by_kind text,
  created_at timestamptz not null default now(),
  unique (item_id, version)
);
create index if not exists brain_item_versions_item on public.brain_item_versions (item_id, version desc);

create table if not exists public.brain_proposals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  section text not null,
  key text not null,
  item_id uuid references public.brain_items(id) on delete set null,
  kind text not null default 'new',
  title text not null,
  body text,
  fields jsonb not null default '{}'::jsonb,
  evidence jsonb not null default '{}'::jsonb,
  reason text,
  origin text not null default 'agent',
  status text not null default 'proposed',
  base_version integer,
  created_by uuid,
  created_by_kind text,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
do $$ begin
  alter table public.brain_proposals add constraint brain_proposals_kind_check check (kind in ('new', 'update'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.brain_proposals add constraint brain_proposals_status_check check (status in ('proposed', 'accepted', 'dismissed'));
exception when duplicate_object then null; end $$;
create unique index if not exists brain_proposals_open on public.brain_proposals (workspace_id, section, key) where status = 'proposed';
create index if not exists brain_proposals_ws on public.brain_proposals (workspace_id, status, created_at desc);

comment on table public.brain_items is 'GET-1400: the GTM Brain, one row per item (section, key). Linked items mirror their source (link_kind/link_id).';
comment on table public.brain_item_versions is 'GET-1400: every saved version of a GTM Brain item. Never edited.';
comment on table public.brain_proposals is 'GET-1400: suggested GTM Brain changes with evidence; accepted or dismissed by a person or their agent.';

alter table public.brain_items enable row level security;
alter table public.brain_item_versions enable row level security;
alter table public.brain_proposals enable row level security;

commit;
