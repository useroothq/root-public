-- GTM insights: our interpretation of an insight (GTM insights page, API plan).
--
-- Once 5 or more accounts raise the same insight, a model reads what they said against what our
-- company does (its ICP, notes and context files) and writes what it means for us and the direction
-- it points. One row per insight (the board topic key, kind × main tag), rewritten when more accounts
-- join. Separate from insight_topic_recommendations, which the /insights page keeps. Idempotent.

begin;

create table if not exists public.gtm_insight_interpretations (
  workspace_id  uuid not null references public.workspaces(id) on delete cascade,
  topic_key     text not null,
  meaning       text not null,
  direction     text,
  refs          text[] not null default '{}',   -- the conversations, in the order [n] cites them
  account_count int not null,                   -- accounts it was written from; more since → rewrite
  created_at    timestamptz not null default now(),
  primary key (workspace_id, topic_key)
);

alter table public.gtm_insight_interpretations enable row level security;

commit;

notify pgrst, 'reload schema';
