-- A workspace can run all of its AI on a Claude runner as well as a Codex one (GET-1862).
ALTER TABLE public.workspaces DROP CONSTRAINT IF EXISTS workspaces_ai_runs_on_check;
ALTER TABLE public.workspaces ADD CONSTRAINT workspaces_ai_runs_on_check CHECK (ai_runs_on IN ('ours', 'codex', 'claude'));
