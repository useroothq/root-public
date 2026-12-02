-- Artifacts: a dashboard (a live grid you come back to) or a report (a saved answer) (GET-1324).
-- Every existing artifact stays a dashboard.
ALTER TABLE public.dashboards ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'dashboard';
ALTER TABLE public.dashboards DROP CONSTRAINT IF EXISTS dashboards_kind_check;
ALTER TABLE public.dashboards ADD CONSTRAINT dashboards_kind_check CHECK (kind IN ('dashboard', 'report'));
