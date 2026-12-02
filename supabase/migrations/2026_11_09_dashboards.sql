-- Company Brain dashboards, authored through external agents. No direct browser DB access.
CREATE TABLE IF NOT EXISTS public.dashboards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  created_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  description text NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
  source text NOT NULL DEFAULT 'External AI' CHECK (length(source) <= 160),
  html text NOT NULL CHECK (length(html) BETWEEN 1 AND 500000),
  data_sources jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(data_sources) = 'array'),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS dashboards_workspace_updated ON public.dashboards(workspace_id, updated_at DESC);
CREATE TABLE IF NOT EXISTS public.dashboard_versions (
  dashboard_id uuid NOT NULL REFERENCES public.dashboards(id) ON DELETE CASCADE,
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  version integer NOT NULL,
  snapshot jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (dashboard_id, version)
);
ALTER TABLE public.dashboards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.dashboard_versions ENABLE ROW LEVEL SECURITY;
-- Server service-role access only. Membership is verified by API authentication middleware.
REVOKE ALL ON public.dashboards, public.dashboard_versions FROM anon, authenticated;
GRANT ALL ON public.dashboards, public.dashboard_versions TO service_role;
CREATE OR REPLACE FUNCTION public.dashboard_bump_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.version := OLD.version + 1;
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE OR REPLACE FUNCTION public.dashboard_keep_version() RETURNS trigger
LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  INSERT INTO public.dashboard_versions(dashboard_id, workspace_id, version, snapshot)
  VALUES (NEW.id, NEW.workspace_id, NEW.version, to_jsonb(NEW));
  RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS dashboard_bump_version ON public.dashboards;
CREATE TRIGGER dashboard_bump_version BEFORE UPDATE ON public.dashboards FOR EACH ROW EXECUTE FUNCTION public.dashboard_bump_version();
DROP TRIGGER IF EXISTS dashboard_keep_version ON public.dashboards;
CREATE TRIGGER dashboard_keep_version AFTER INSERT OR UPDATE ON public.dashboards FOR EACH ROW EXECUTE FUNCTION public.dashboard_keep_version();
