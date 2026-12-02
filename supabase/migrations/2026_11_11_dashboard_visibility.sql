-- Dashboards: private (only the person who made it) or workspace (GET-1253). Every existing dashboard
-- stays shared with the workspace. The API decides who sees one; the browser has no table access.
ALTER TABLE public.dashboards ADD COLUMN IF NOT EXISTS visibility text NOT NULL DEFAULT 'workspace';
ALTER TABLE public.dashboards DROP CONSTRAINT IF EXISTS dashboards_visibility_check;
ALTER TABLE public.dashboards ADD CONSTRAINT dashboards_visibility_check CHECK (visibility IN ('private', 'workspace'));
