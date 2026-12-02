-- How a workspace reads its mail (GET-1328), set in onboarding and in Settings → Permissions.
-- personal_addresses: 'track' (as before: people from gmail.com, outlook.com… are created like any
--   other) or 'skip' (mail and calendar discovery leave personal addresses out).
-- history_days: how far back the first history read goes. 90 by default; 180 and 365 on request.
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS personal_addresses text NOT NULL DEFAULT 'track';
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS history_days integer NOT NULL DEFAULT 90;
