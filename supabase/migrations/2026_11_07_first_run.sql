-- First run (GET-1189): a new person's first pages (their workspace, Google, a notetaker, the
-- setting-up screen) until users.account_setup_completed_at is set. The column already exists on
-- most databases, unused; add it where it doesn't. Everyone already here is marked through, so
-- only people who sign up from now on see the first pages.
alter table public.users add column if not exists account_setup_completed_at timestamptz;

update public.users set account_setup_completed_at = now() where account_setup_completed_at is null;
