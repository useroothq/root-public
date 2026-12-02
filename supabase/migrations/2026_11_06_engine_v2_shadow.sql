-- Conversation engine v2 in shadow (GET-1171): what the new engine read from each conversation, and
-- the running understanding of each account it built, kept apart from everything the app shows.
-- Profile, Memory and Tasks are not touched. Additive and safe to re-run.
begin;

create table if not exists public.engine_v2_runs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  run_label text not null,                 -- one CLI run: "2026-11-06 sonnet", to compare runs
  kind text not null check (kind in ('conversation', 'account')),
  source_ref text,                         -- the conversation (kind conversation)
  entity_id uuid,                          -- the account (kind account)
  occurred_at timestamptz,
  title text,
  output jsonb not null default '{}'::jsonb,   -- items, dropped, reads, memo, call, metrics, changes, story…
  usage jsonb not null default '{}'::jsonb,    -- model, tokens, cost and time per pass
  created_at timestamptz not null default now()
);
create index if not exists engine_v2_runs_ws on public.engine_v2_runs (workspace_id, run_label, kind);
create index if not exists engine_v2_runs_ref on public.engine_v2_runs (workspace_id, source_ref);

alter table public.engine_v2_runs enable row level security;

commit;
