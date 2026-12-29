-- Multi-Brain support per workspace (2026-12-27):
-- 1. Extends public.brains with kind, is_default, and optional github_repo.
-- 2. Backfills one default brain per existing workspace (promoting slug='gtm' or creating one).
-- 3. Adds nullable brain_id + shared_source_file_id on workspace_context_files and brain_id on
--    brain_proposals, backfilling existing rows to their workspace's default brain.
-- 4. Updates unique path / open-proposal indexes to scope by (workspace_id, brain_id) so multiple
--    brains in the same workspace can each have brain/BRAIN.md, COMPANY.md, icp/core.md, etc.

ALTER TABLE public.brains
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'product',
  ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS github_repo text,
  ADD COLUMN IF NOT EXISTS scope_summary text NOT NULL DEFAULT '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'brains_kind_check'
  ) THEN
    ALTER TABLE public.brains
      ADD CONSTRAINT brains_kind_check
      CHECK (kind IN ('product', 'service', 'brand', 'custom'));
  END IF;
END $$;

-- At most one active default brain per workspace.
CREATE UNIQUE INDEX IF NOT EXISTS brains_one_default_per_workspace
  ON public.brains (workspace_id)
  WHERE is_default = true AND archived_at IS NULL;

-- Backfill: promote each workspace's existing 'gtm' (or earliest active) brain to default.
WITH ranked AS (
  SELECT id, workspace_id,
         ROW_NUMBER() OVER (
           PARTITION BY workspace_id
           ORDER BY (slug = 'gtm') DESC, created_at ASC, id ASC
         ) AS rn
  FROM public.brains
  WHERE archived_at IS NULL
)
UPDATE public.brains b
SET is_default = true
FROM ranked r
WHERE b.id = r.id
  AND r.rn = 1
  AND NOT EXISTS (
    SELECT 1 FROM public.brains d
    WHERE d.workspace_id = b.workspace_id
      AND d.is_default = true
      AND d.archived_at IS NULL
  );

-- Create a default brain for any workspace that does not yet have one.
INSERT INTO public.brains (workspace_id, slug, name, template, kind, is_default)
SELECT w.id, 'gtm', 'Brain', 'gtm', 'product', true
FROM public.workspaces w
WHERE NOT EXISTS (
  SELECT 1 FROM public.brains b
  WHERE b.workspace_id = w.id
    AND b.archived_at IS NULL
)
ON CONFLICT (workspace_id, slug) DO UPDATE
  SET is_default = true
  WHERE public.brains.archived_at IS NULL;

-- Add brain_id and shared_source_file_id to workspace_context_files.
ALTER TABLE public.workspace_context_files
  ADD COLUMN IF NOT EXISTS brain_id uuid REFERENCES public.brains(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS shared_source_file_id uuid REFERENCES public.workspace_context_files(id) ON DELETE SET NULL;

-- Backfill existing brain files (path IS NOT NULL) to each workspace's default brain.
UPDATE public.workspace_context_files f
SET brain_id = b.id
FROM public.brains b
WHERE f.workspace_id = b.workspace_id
  AND b.is_default = true
  AND b.archived_at IS NULL
  AND f.path IS NOT NULL
  AND f.brain_id IS NULL;

-- Scope brain file path uniqueness by (workspace_id, brain_id, path).
DROP INDEX IF EXISTS public.workspace_context_files_path;
CREATE UNIQUE INDEX workspace_context_files_path
  ON public.workspace_context_files (
    workspace_id,
    COALESCE(brain_id, '00000000-0000-0000-0000-000000000000'::uuid),
    path
  )
  WHERE path IS NOT NULL;

CREATE INDEX IF NOT EXISTS workspace_context_files_brain_idx
  ON public.workspace_context_files (workspace_id, brain_id, path)
  WHERE path IS NOT NULL;

-- Add brain_id to brain_proposals and backfill to each workspace's default brain.
ALTER TABLE public.brain_proposals
  ADD COLUMN IF NOT EXISTS brain_id uuid REFERENCES public.brains(id) ON DELETE CASCADE;

UPDATE public.brain_proposals p
SET brain_id = b.id
FROM public.brains b
WHERE p.workspace_id = b.workspace_id
  AND b.is_default = true
  AND b.archived_at IS NULL
  AND p.brain_id IS NULL;

-- Scope open-proposal uniqueness by (workspace_id, brain_id).
DROP INDEX IF EXISTS public.brain_proposals_open;
CREATE UNIQUE INDEX brain_proposals_open
  ON public.brain_proposals (
    workspace_id,
    COALESCE(brain_id, '00000000-0000-0000-0000-000000000000'::uuid),
    section,
    key
  )
  WHERE status = 'proposed';

DROP INDEX IF EXISTS public.brain_proposals_open_path;
CREATE UNIQUE INDEX brain_proposals_open_path
  ON public.brain_proposals (
    workspace_id,
    COALESCE(brain_id, '00000000-0000-0000-0000-000000000000'::uuid),
    path
  )
  WHERE status = 'proposed' AND path IS NOT NULL;

CREATE INDEX IF NOT EXISTS brain_proposals_brain_idx
  ON public.brain_proposals (workspace_id, brain_id, status, created_at DESC);

COMMENT ON COLUMN public.workspace_context_files.brain_id IS
  'Multi-brain: which brain in public.brains owns this brain/* file (null = workspace default).';
COMMENT ON COLUMN public.workspace_context_files.shared_source_file_id IS
  'Multi-brain: optional link to another brain file (e.g. primary brain icp/core.md) mounted live without duplicating edits.';
COMMENT ON COLUMN public.brain_proposals.brain_id IS
  'Multi-brain: which brain in public.brains this proposal targets (null = workspace default).';
