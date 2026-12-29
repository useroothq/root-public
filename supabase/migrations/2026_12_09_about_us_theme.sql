-- What a customer said about our product (a bug, friction, slow setup) gets the theme its words fit,
-- so the complaints board counts it beside the facts filed in the same theme (GET-1859).
ALTER TABLE public.about_us_claims ADD COLUMN IF NOT EXISTS theme_id uuid;
ALTER TABLE public.about_us_claims DROP CONSTRAINT IF EXISTS about_us_claims_theme_id_fkey;
ALTER TABLE public.about_us_claims ADD CONSTRAINT about_us_claims_theme_id_fkey FOREIGN KEY (theme_id) REFERENCES public.fact_themes(id) ON DELETE SET NULL;
