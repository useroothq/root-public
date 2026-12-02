-- GET-1216: each person picks the language the app speaks to them in. English or German,
-- English by default. Per user, not per workspace: it follows the person across devices and
-- workspaces, and a colleague in the same workspace keeps their own. Only the app's own words
-- change; a workspace's data (object names, field labels, options, values) is never translated.
-- The app reads a missing column as English, so it keeps working before this is applied.
-- Idempotent.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS language text NOT NULL DEFAULT 'en';

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_language_check') THEN
    ALTER TABLE public.users ADD CONSTRAINT users_language_check CHECK (language IN ('en', 'de'));
  END IF;
END $$;
