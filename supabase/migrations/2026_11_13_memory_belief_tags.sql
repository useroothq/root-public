-- GET-1298: what KIND of statement a Pulse point is (objection, feature_ask, bug, decision...),
-- across topics. 0 to 2 per point; the Insights board's lanes live on as these.
BEGIN;
ALTER TABLE public.memory_beliefs ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS memory_beliefs_tags ON public.memory_beliefs USING gin (tags);
COMMIT;
