-- GET-1356: a person turns reading on their own plan off and on, and removes a runner while it runs.
-- own_reading_off: their runners get no calls and no new reads start; what's new waits until it's on.
-- remove_requested_at: the runner is told on its next poll to uninstall itself.
alter table public.workspace_members add column if not exists own_reading_off boolean not null default false;
alter table public.own_model_runners add column if not exists remove_requested_at timestamptz;
