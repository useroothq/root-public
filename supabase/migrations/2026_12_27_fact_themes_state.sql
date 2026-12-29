-- Persist Voice of Customer theme state directly on fact_themes (and align voice_themes)
-- so Status, Priority, Assignee, Linear links, Reactions, Comments, and Reports survive refresh.

ALTER TABLE public.fact_themes
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'Open',
  ADD COLUMN IF NOT EXISTS priority text,
  ADD COLUMN IF NOT EXISTS assignee_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS linear_issue jsonb,
  ADD COLUMN IF NOT EXISTS reactions jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS comments jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS reports jsonb NOT NULL DEFAULT '[]'::jsonb;

ALTER TABLE public.voice_themes
  ADD COLUMN IF NOT EXISTS assignee_user_id uuid REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS reports jsonb NOT NULL DEFAULT '[]'::jsonb;
