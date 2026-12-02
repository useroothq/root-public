-- A new workspace is open (GET-1060). The column default on production is already true: the change
-- in 2026_08_09_default_closed_visibility.sql never reached it, so this brings the migrations and
-- schema.sql back in line. Existing workspaces keep the setting they have.
SET lock_timeout = '5s';

ALTER TABLE public.workspaces
  ALTER COLUMN open_account_visibility SET DEFAULT true;

COMMENT ON COLUMN public.workspaces.open_account_visibility IS
  'When true (default), every member reads every account. When false, a member sees only accounts they own / are in touch with; owners and admins always see all.';
