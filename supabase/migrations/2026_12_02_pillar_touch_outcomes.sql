-- GET-1594: Intelligence · Synthesize. The buyer's next move after each of our touches (won, advanced,
-- booked, a positive reply or signal, a reply; an objection, a negative reply, lost; no reply; quiet),
-- its score and when it happened. Filled by core brain/resonance.mjs fillTouchOutcomes; rolled up per
-- Brain file and slice by resonance(). Needs 2026_12_01_pillar_touches.sql first.

begin;

alter table public.pillar_touches add column if not exists outcome text;
alter table public.pillar_touches add column if not exists outcome_score real;
alter table public.pillar_touches add column if not exists outcome_at timestamptz;
alter table public.pillar_touches add column if not exists outcome_checked_at timestamptz;
do $$ begin
  alter table public.pillar_touches add constraint pillar_touches_outcome_check check (outcome is null or outcome in
    ('won', 'advanced', 'booked', 'positive_reply', 'signal', 'replied', 'no_reply', 'objection', 'negative_reply', 'quiet', 'lost'));
exception when duplicate_object then null; end $$;
create index if not exists pillar_touches_open on public.pillar_touches (workspace_id, said_at) where side = 'ours' and row_type = 'touch';

commit;
