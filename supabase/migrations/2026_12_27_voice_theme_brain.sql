-- Voice of Customer multi-brain routing: tag fact_themes and voice_themes with a target brain (or shared)

ALTER TABLE public.fact_themes
  ADD COLUMN IF NOT EXISTS brain_id uuid REFERENCES public.brains(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS brain_scope text NOT NULL DEFAULT 'auto'
    CHECK (brain_scope IN ('auto', 'assigned', 'shared'));

ALTER TABLE public.voice_themes
  ADD COLUMN IF NOT EXISTS brain_id uuid REFERENCES public.brains(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS brain_scope text NOT NULL DEFAULT 'auto'
    CHECK (brain_scope IN ('auto', 'assigned', 'shared'));

CREATE INDEX IF NOT EXISTS fact_themes_ws_brain_idx
  ON public.fact_themes (workspace_id, brain_id);

CREATE INDEX IF NOT EXISTS voice_themes_ws_brain_idx
  ON public.voice_themes (workspace_id, brain_id);
