-- A document can be shared with specific people or teams (GTM roles).
alter table public.workspace_context_files add column if not exists shared_user_ids uuid[] not null default '{}';
alter table public.workspace_context_files add column if not exists shared_roles text[] not null default '{}';
alter table public.workspace_context_files drop constraint if exists workspace_context_files_visibility_check;
alter table public.workspace_context_files add constraint workspace_context_files_visibility_check
  check (visibility = any (array['boxes'::text, 'workspace'::text, 'operators'::text, 'people'::text]));
alter table public.workspace_context_files drop constraint if exists workspace_context_files_visibility_before_icp_check;
alter table public.workspace_context_files add constraint workspace_context_files_visibility_before_icp_check
  check (visibility_before_icp = any (array['boxes'::text, 'workspace'::text, 'operators'::text, 'people'::text]));
