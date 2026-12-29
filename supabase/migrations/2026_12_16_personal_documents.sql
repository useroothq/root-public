-- Personal documents (GET-1941): personal briefs (e.g. post-meeting briefs from internal
-- calls or personal workflows) stay private to author_user_id and out of the shared GTM Brain.
ALTER TABLE public.documents
  ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'workspace'
  CONSTRAINT documents_visibility_check CHECK (visibility IN ('workspace', 'personal'));

CREATE INDEX IF NOT EXISTS idx_documents_workspace_visibility_author
  ON public.documents (workspace_id, visibility, author_user_id, created_at DESC)
  WHERE status = 'live';
