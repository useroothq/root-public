-- Personal addresses are each person's choice for their own inbox (GET-1337), set in onboarding and
-- in Settings → Profile → Permissions. NULL: they never chose, so the workspace's setting applies
-- (workspaces.personal_addresses, GET-1328, now only that default).
ALTER TABLE public.workspace_members ADD COLUMN IF NOT EXISTS personal_addresses text
  CHECK (personal_addresses IS NULL OR personal_addresses IN ('track', 'skip'));
