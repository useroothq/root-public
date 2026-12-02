-- Shared topics and record topics, in groups (GET-1277).
--
-- A SHARED topic is what the company tracks across everyone: itself (named after it, group
-- Company), its product, website, pitches, each competitor (group Competitors), the market. A
-- RECORD topic is about one person or account and nobody else (their visa, their own plans): it
-- shows on that record's Profile, never in the workspace's Memory. grp is the shared topic's group.
-- Additive and safe to re-run.
begin;
alter table public.memory_topics add column if not exists kind text not null default 'shared';
alter table public.memory_topics add column if not exists grp text;
do $$ begin
  alter table public.memory_topics add constraint memory_topics_kind check (kind in ('shared', 'record'));
exception when duplicate_object then null; end $$;
commit;
