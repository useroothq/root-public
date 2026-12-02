-- GET-1593: Intelligence · Map. Every claim from a conversation, ours and the buyer's, tagged to the
-- Brain file it used or raised (a pillar, a capability, an objection, a signal), with the account's
-- Brain cell and, for our side, whether it was on the Brain (adherence). Resonance (GET-1594) and the
-- learning loops (GET-1595) read these rows. Written by core brain/mapTouches.mjs; service role only.

begin;

create table if not exists public.pillar_touches (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  claim_id uuid not null,
  row_type text not null default 'touch',
  side text not null,
  category text not null,
  source_ref text,
  observation_id uuid,
  company_id uuid,
  contact_id uuid,
  rep text,
  brain_path text,
  brain_kind text,
  match_how text not null default 'none',
  match_score real,
  segment text,
  persona text,
  motion text,
  adherence text,
  said_at timestamptz,
  brain_rev text,
  mapped_at timestamptz not null default now()
);
do $$ begin
  alter table public.pillar_touches add constraint pillar_touches_row_type_check check (row_type in ('touch', 'missed'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.pillar_touches add constraint pillar_touches_side_check check (side in ('ours', 'buyer'));
exception when duplicate_object then null; end $$;
do $$ begin
  alter table public.pillar_touches add constraint pillar_touches_adherence_check check (adherence is null or adherence in ('on', 'off', 'missed'));
exception when duplicate_object then null; end $$;
create unique index if not exists pillar_touches_claim on public.pillar_touches (workspace_id, claim_id, row_type);
create index if not exists pillar_touches_path on public.pillar_touches (workspace_id, brain_path) where brain_path is not null;
create index if not exists pillar_touches_said on public.pillar_touches (workspace_id, said_at desc);

comment on table public.pillar_touches is 'GET-1593: claims from conversations mapped to the GTM Brain (pillar, capability, objection, signal), with segment, persona and adherence. One row per claim, plus a missed row when an answered objection went unanswered.';

-- What each workspace was last mapped against: a changed Brain re-maps the window.
create table if not exists public.brain_map_state (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  brain_rev text,
  mapped_through timestamptz,
  updated_at timestamptz not null default now()
);

comment on table public.brain_map_state is 'GET-1593: the Brain fingerprint and time each workspace was last mapped through (Intelligence · Map).';

alter table public.pillar_touches enable row level security;
alter table public.brain_map_state enable row level security;

commit;
