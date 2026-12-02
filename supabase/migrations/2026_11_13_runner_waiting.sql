-- What waits for a person's runner (GET-1306): counted by the worker with the readers' own selection
-- ({ email_thread, meeting }), and when. Shown on Settings → AI subscription.
ALTER TABLE public.own_model_runners ADD COLUMN IF NOT EXISTS waiting jsonb;
ALTER TABLE public.own_model_runners ADD COLUMN IF NOT EXISTS waiting_at timestamptz;
