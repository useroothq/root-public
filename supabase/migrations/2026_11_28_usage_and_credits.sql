-- Two meters: usage in dollars (our models) and data credits (providers, signals), with top-ups
-- (GET-1446, pricing of 2026-11-19).
--
-- 1. credit_grants becomes the ledger of what was GRANTED beyond a level's monthly allowance: top-ups
--    bought, and grants by hand. A row with `meter` set is read by the meters; the older rows
--    (meter null: the "1 credit = 1 conversation read" base grants, refills, packs and paid
--    backfills) are history and are never read. The level's own allowance is not written here:
--    it comes from the level catalogue, one grant per period, so a level change needs no backfill.
--      meter       'usage' (amount in dollars at list price) | 'credits' (amount in credits)
--      amount      what was granted
--      expires_at  when what is left of it expires (the end of the period after the one it was bought in)
--    `credits` stays NOT NULL for the old readers' sake: a usage top-up writes 0 there.
-- 2. data_credit_usage: what each data lookup spent, in credits. `ref` makes a charge idempotent
--    (a tracked account's signals are charged once a month: ref 'signals:<entity>:<YYYY-MM>').
-- 3. meter_usage_daily(): llm_usage summed per day, feature and request kind, so the usage meter
--    reads a few hundred rows instead of every model call.
-- 4. agent_routines.run_cap_usd: the most one run of a workflow may spend, at list price. Null =
--    the default cap (three times its estimate, at least $0.25).
--
-- Additive only. Nothing is dropped; the old meter's code is gone, its rows stay.

-- 1 ─────────────────────────────────────────────────────────────────────────────────────────────
do $$ begin
  if to_regclass('public.credit_grants') is null then
    create table public.credit_grants (
      id bigint generated always as identity primary key,
      team_id uuid not null,
      credits integer not null,
      kind text default 'grant'::text not null,
      note text,
      stripe_session_id text,
      created_at timestamp with time zone default now() not null
    );
    alter table public.credit_grants enable row level security;
    create unique index if not exists credit_grants_stripe_session_uniq
      on public.credit_grants (stripe_session_id) where stripe_session_id is not null;
    create index if not exists credit_grants_team_idx on public.credit_grants (team_id);
  end if;
end $$;

alter table public.credit_grants add column if not exists meter text;
alter table public.credit_grants add column if not exists amount numeric(12,4);
alter table public.credit_grants add column if not exists expires_at timestamp with time zone;
alter table public.credit_grants add column if not exists workspace_id uuid;

do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'credit_grants_meter_check') then
    alter table public.credit_grants add constraint credit_grants_meter_check
      check (meter is null or (meter in ('usage', 'credits') and amount is not null and amount > 0));
  end if;
end $$;

create index if not exists credit_grants_meter_idx
  on public.credit_grants (team_id, meter, expires_at) where meter is not null;

-- 2 ─────────────────────────────────────────────────────────────────────────────────────────────
create table if not exists public.data_credit_usage (
  id bigint generated always as identity primary key,
  team_id uuid,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category text not null check (category in ('enrichment', 'signals', 'research')),
  credits integer not null check (credits >= 0),
  reason text not null,
  ref text,
  occurred_at timestamp with time zone default now() not null
);
alter table public.data_credit_usage enable row level security;
create index if not exists data_credit_usage_ws_time_idx on public.data_credit_usage (workspace_id, occurred_at);
create unique index if not exists data_credit_usage_ref_uniq on public.data_credit_usage (workspace_id, ref) where ref is not null;

-- 3 ─────────────────────────────────────────────────────────────────────────────────────────────
create or replace function public.meter_usage_daily(ws_ids uuid[], since timestamp with time zone)
returns table (day date, feature text, request_kind text, model text, cost_usd numeric)
language sql stable
set search_path = public
as $$
  select (u.occurred_at at time zone 'UTC')::date as day,
         u.feature,
         -- Only the prefixes the meter reads; any other request id (a provider's message id) is
         -- null, so the result stays one row per day, feature and model.
         case split_part(coalesce(u.request_id, ''), ':', 1)
           when 'automation-run' then 'automation-run'
           when 'backfill' then 'backfill'
           else null
         end as request_kind,
         u.model,
         sum(u.cost_usd) as cost_usd
    from public.llm_usage u
   where u.workspace_id = any(ws_ids)
     and u.occurred_at >= since
   group by 1, 2, 3, 4
   order by 1, 2, 3, 4
$$;
revoke all on function public.meter_usage_daily(uuid[], timestamp with time zone) from public, anon, authenticated;

-- 4 ─────────────────────────────────────────────────────────────────────────────────────────────
alter table public.agent_routines add column if not exists run_cap_usd numeric(10,2);
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'agent_routines_run_cap_usd_check') then
    alter table public.agent_routines add constraint agent_routines_run_cap_usd_check
      check (run_cap_usd is null or run_cap_usd > 0);
  end if;
end $$;
