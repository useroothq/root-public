-- GET-1231: workspace branding. Each company can make the app look like its own OS: an accent
-- colour, the sidebar style, corners, font, light and dark logos, an app icon and the browser tab.
-- One jsonb per workspace, validated by the API (apps/api/src/lib/branding.mjs) and written only by
-- an owner or admin. '{}' means Ownable's own look. Images are https URLs or small data URLs (the
-- API caps each at 200,000 characters), so the size check below is a backstop, not the limit.
-- The app reads a missing column as unbranded, so it keeps working before this is applied.
-- Idempotent.
ALTER TABLE public.workspaces ADD COLUMN IF NOT EXISTS branding jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'workspaces_branding_check') THEN
    ALTER TABLE public.workspaces ADD CONSTRAINT workspaces_branding_check
      CHECK (jsonb_typeof(branding) = 'object' AND pg_column_size(branding) < 1000000);
  END IF;
END $$;

COMMENT ON COLUMN public.workspaces.branding IS
  'Workspace branding (GET-1231): {accent, sidebar, corners, font, logo_light, logo_dark, icon, browser_tab}. {} = Ownable''s look. Validated by the API.';
