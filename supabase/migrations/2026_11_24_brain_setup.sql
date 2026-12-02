-- GET-1400 PR 2: the GTM Brain's research setup. One row per run: the seven steps (research the
-- company, ICP and personas, competitors, hiring and tech stack, voice, keywords, buying signals),
-- each with its state. mode 'agent': the user's own agent does the research over MCP (brain
-- { action: "setup" }) and marks steps done; mode 'server': the worker does what it can (the website,
-- the starter's own business email, a web search when the server has one) on the workspace's AI
-- source. Every result is a PROPOSAL in brain_proposals (origin 'setup'), never a live item.
-- Additive and safe to re-run. Needs 2026_11_23_gtm_brain.sql.
begin;

create table if not exists public.brain_setup_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  started_by uuid,
  mode text not null default 'agent',
  status text not null default 'queued',
  steps jsonb not null default '[]'::jsonb,
  ai_source text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  finished_at timestamptz
);
do $$ begin
  alter table public.brain_setup_runs add constraint brain_setup_runs_mode_check check (mode in ('agent', 'server'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.brain_setup_runs add constraint brain_setup_runs_status_check check (status in ('queued', 'running', 'waiting', 'done', 'canceled'));
exception when duplicate_object then null; end $$;
create index if not exists brain_setup_runs_ws on public.brain_setup_runs (workspace_id, created_at desc);
create index if not exists brain_setup_runs_open on public.brain_setup_runs (status, updated_at) where mode = 'server' and status in ('queued', 'running', 'waiting');

comment on table public.brain_setup_runs is 'GET-1400: GTM Brain research setup runs, one row per run, steps with their state. Results are proposals.';

alter table public.brain_setup_runs enable row level security;

commit;
