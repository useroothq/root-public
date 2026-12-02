-- GET-1615: the warehouse's raw layer. Every CRM record a sync reads, kept as the provider sent it, its
-- property history, and one row per sync run (packages/core/src/integrations/crm/rawStore.ts). The typed
-- model tables people query (accounts, people, deals, activities) are built on top of these, and SQL
-- access reads them read-only; only the sync writes here. HubSpot first.
--
-- Until it is applied the sync runs exactly as before: every write to these tables fails soft into one
-- warning per run. New tables only, no index build on an existing table. Safe to re-run.

-- The latest version of each record, as the provider sent it. One row per record, upserted on every read.
create table if not exists public.crm_raw_records (
  workspace_id      uuid        not null references public.workspaces(id) on delete cascade,
  provider          text        not null,           -- 'hubspot'
  object_type       text        not null,           -- 'companies', 'contacts', 'deals', 'calls', 'line_items', ...
  external_id       text        not null,           -- the provider's own id
  properties        jsonb       not null default '{}'::jsonb,
  source_created_at timestamptz,
  source_updated_at timestamptz,                    -- when the provider last changed it
  archived          boolean     not null default false,
  payload_hash      text        not null,           -- sha1 of the properties, to tell a change from a re-read
  first_seen_at     timestamptz not null default now(),
  fetched_at        timestamptz not null default now(),
  primary key (workspace_id, provider, object_type, external_id)
);
create index if not exists crm_raw_records_updated
  on public.crm_raw_records (workspace_id, provider, object_type, source_updated_at desc);
alter table public.crm_raw_records enable row level security;

-- Every change to a tracked property (deal stage, amount, close date; contact lifecycle), as the provider
-- reports it. Re-reading the same history writes nothing new.
create table if not exists public.crm_raw_property_history (
  workspace_id uuid        not null references public.workspaces(id) on delete cascade,
  provider     text        not null,
  object_type  text        not null,
  external_id  text        not null,
  property     text        not null,
  value        text,
  changed_at   timestamptz not null,
  source_type  text,                                -- e.g. CRM_UI, INTEGRATION, IMPORT
  source_id    text,
  fetched_at   timestamptz not null default now(),
  primary key (workspace_id, provider, object_type, external_id, property, changed_at)
);
alter table public.crm_raw_property_history enable row level security;

-- One row per sync run: what started it, when it ran, what it read and how it ended. This is what
-- "last synced 11 hours ago" and a source's health read.
create table if not exists public.crm_sync_runs (
  id           uuid        primary key,
  workspace_id uuid        not null references public.workspaces(id) on delete cascade,
  provider     text        not null,
  trigger      text,                                -- connect, auto, auto_deals, manual, agent
  tier         text,                                -- full, deals
  since        timestamptz,                         -- the cursor the run read from; null on a first import
  status       text        not null default 'running', -- running, success, partial, failed
  started_at   timestamptz not null default now(),
  finished_at  timestamptz,
  counts       jsonb       not null default '{}'::jsonb,
  errors       jsonb       not null default '[]'::jsonb,
  warnings     integer     not null default 0,
  truncated    jsonb       not null default '[]'::jsonb,
  raw_records  integer     not null default 0
);
create index if not exists crm_sync_runs_recent
  on public.crm_sync_runs (workspace_id, provider, started_at desc);
alter table public.crm_sync_runs enable row level security;

-- Only the sync (service role) writes these; no policies, so no one else reads or writes them directly.
-- SQL access (GET-1616) will read them through its own read-only, workspace-scoped path.
