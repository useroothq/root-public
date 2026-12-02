-- The context library's RevBox side (GET-875): which RevBoxes a workspace_context_files row is TAGGED
-- to, so the same file serves several boxes, and the copy of every legacy per-box reference into the
-- library. Split out of 2026_10_15_context_library.sql on 2026-10-29, when the library itself went
-- open source (supabase/migrations/). Runs after that file and 2026_10_14_revboxes.sql (it needs
-- workspace_context_files, revboxes(id, workspace_id) and revbox_context). One transaction.
-- Idempotent: re-running it creates nothing twice and adopts any revbox_context row written since the
-- last run. Production ran it as part of the original file on 2026-10-15.
--
--   revbox_context_links     (revbox_id, context_file_id): which boxes a file is tagged to. A run
--                            reads ONLY the files linked to its box, whatever their visibility.
--
-- revbox_context is kept (no breaking drop in this release): every row is copied into a file with the
-- SAME id plus one link, so job snapshots that recorded context ids still name the same thing, and
-- the API reads the legacy rows next to the links until the table is retired.
-- Service role only, like every revbox table.
BEGIN;

CREATE TABLE IF NOT EXISTS public.revbox_context_links (
  revbox_id uuid NOT NULL,
  context_file_id uuid NOT NULL,
  workspace_id uuid NOT NULL,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (revbox_id, context_file_id),
  -- Both sides in the same workspace; deleting the box or the file drops the tag.
  FOREIGN KEY (revbox_id, workspace_id) REFERENCES public.revboxes(id, workspace_id) ON DELETE CASCADE,
  FOREIGN KEY (context_file_id, workspace_id) REFERENCES public.workspace_context_files(id, workspace_id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS revbox_context_links_file
  ON public.revbox_context_links(workspace_id, context_file_id);

ALTER TABLE public.revbox_context_links ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.revbox_context_links FROM anon, authenticated;
GRANT ALL ON public.revbox_context_links TO service_role;

-- Backfill: one file per revbox_context row (same id, title, body, document, author, time; kind
-- 'reference', visibility 'boxes' = still private to that box) and one link to its box. A title like
-- "ICP.md" is NOT marked ICP: that stays an explicit choice in Settings > Context.
INSERT INTO public.workspace_context_files (id, workspace_id, title, kind, body, document_id, visibility, created_by, created_at, updated_at)
SELECT c.id, c.workspace_id, c.title, 'reference', c.body, c.document_id, 'boxes', c.created_by, c.created_at, c.created_at
FROM public.revbox_context c
ON CONFLICT (id) DO NOTHING;

INSERT INTO public.revbox_context_links (revbox_id, context_file_id, workspace_id, created_by, created_at)
SELECT c.revbox_id, c.id, c.workspace_id, c.created_by, c.created_at
FROM public.revbox_context c
JOIN public.workspace_context_files f ON f.id = c.id AND f.workspace_id = c.workspace_id
ON CONFLICT (revbox_id, context_file_id) DO NOTHING;

COMMENT ON TABLE public.revbox_context_links IS
  'Which RevBoxes a workspace_context_files row is tagged to (GET-875). A box''s runs read only the files linked here.';
COMMENT ON TABLE public.revbox_context IS
  'LEGACY (GET-875): per-box references, copied into workspace_context_files + revbox_context_links by 2026_10_15_context_library_links.sql. Still read next to the links; new context is written to the library.';

COMMIT;
