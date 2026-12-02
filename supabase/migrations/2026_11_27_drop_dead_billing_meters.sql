-- Drop the dead billing meters and their objects (GET-1444, decided 2026-11-19).
--
-- The retrieval (ops) meter, the active-account meter, the records meter, op top-up packs and the
-- per-workspace agent credit cost function are gone from the code: nothing in the api, worker,
-- core, mcp or frontend reads or writes any of these any more. Credits are the one meter.
--
-- Apply AFTER the code from GET-1444 is deployed: the code before it still reads the grace tables
-- and team_account_usage, and the worker still calls refresh_team_account_usage().
--
-- No CASCADE: if anything still depends on one of these, the drop fails and says what, instead of
-- taking a view down with it. Re-runnable (IF EXISTS everywhere).

BEGIN;

-- Functions first: their SQL bodies name the tables below.
DROP FUNCTION IF EXISTS public.refresh_team_account_usage(uuid);
DROP FUNCTION IF EXISTS public.team_active_accounts(uuid[]);
DROP FUNCTION IF EXISTS public.active_account_interaction_properties();
DROP FUNCTION IF EXISTS public.team_agent_credit_cost(uuid[], timestamptz, text[]);

-- The meters' state: grace clocks for the three retired meters, and the remembered account count.
DROP TABLE IF EXISTS public.team_account_usage;
DROP TABLE IF EXISTS public.team_accounts_grace;
DROP TABLE IF EXISTS public.team_ops_grace;
DROP TABLE IF EXISTS public.team_records_grace;

-- Op top-up packs: never sold since the pure-tier model.
DROP TABLE IF EXISTS public.op_pack_purchases;
ALTER TABLE public.teams DROP COLUMN IF EXISTS ops_topup_balance;
ALTER TABLE public.teams DROP COLUMN IF EXISTS stripe_payment_method_id;

COMMIT;
