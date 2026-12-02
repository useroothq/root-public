-- Time indexes for the worker's cross-workspace sweeps (GET-1478).
--
-- Several worker jobs look across every workspace for what changed recently:
--   observations by ingested_at  (retryUnreadMeetings, the company summary stage sweep)
--   claims by computed_at        (the account summary catch-up)
--   claims by invalid_at         (accounts whose facts were retired in the window)
-- None of these columns had an index without workspace_id in front, so every run read the whole
-- table: 1.5 to 4.5 s per query on the smallest database, thousands of times a day. That load made
-- every app request wait (half of all API requests over 10 s on 2026-11-21). A window of a few days
-- is a small slice of each table, so a plain btree on the time column is enough.
--
-- CONCURRENTLY: these tables are written all the time; the index builds must not lock them.
-- Run each statement on its own (not inside a transaction).
CREATE INDEX CONCURRENTLY IF NOT EXISTS observations_ingested_at
  ON public.observations (ingested_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS claims_computed_at
  ON public.claims (computed_at);

CREATE INDEX CONCURRENTLY IF NOT EXISTS claims_retired_at
  ON public.claims (invalid_at) WHERE invalid_at IS NOT NULL;
