-- The 2026-11-02 assignments tables were created with row level security on and no grants, so the
-- API's service role could not read them: every MCP connect failed on /v2/desk ("permission denied
-- for table workspace_desk_seen"), and with it the agent's skills, assign and changes (GET-1174).
grant select, insert, update, delete on public.workspace_assignments to service_role;
grant select, insert, update, delete on public.workspace_changes to service_role;
grant select, insert, update, delete on public.workspace_desk_seen to service_role;
