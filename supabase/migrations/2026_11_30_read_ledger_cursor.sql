-- GET-1555: where each workspace's read-ledger sweep stopped (apps/worker/src/workers/readLedger.mjs).
-- The sweep used to start at the last billable read, so a workspace whose new claims are not billable
-- re-read up to 60 days of claims every 15 minutes and ran the database's CPU out. With this table the
-- next sweep starts where the last one stopped (less a 5-minute overlap). Until it is applied, the
-- sweep behaves as before. Small and additive: no index build on a big table. Safe to re-run.
create table if not exists public.read_ledger_cursor (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  swept_to timestamptz not null,
  updated_at timestamptz not null default now()
);
alter table public.read_ledger_cursor enable row level security;
-- Only the worker (service role) reads and writes it; no policies, so no one else can.
