-- Why a runner is paused (GET-1303): 'limit' (its plan's limit, until limited_until), 'signed_out'
-- (the person has to sign in to claude or codex again), 'outage' (the model isn't answering).
-- away_notified_at: when its person was emailed that it has been away a day; a heartbeat after it
-- re-arms the email for the next time.
ALTER TABLE public.own_model_runners ADD COLUMN IF NOT EXISTS limit_reason text;
ALTER TABLE public.own_model_runners ADD COLUMN IF NOT EXISTS away_notified_at timestamptz;
