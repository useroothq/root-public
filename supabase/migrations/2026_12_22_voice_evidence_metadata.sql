-- Add provenance metadata JSONB column to voice_evidence (GET-1972, GET-1973)
-- Holds confirmed, confirmed_by, confirmed_at, classified_by, voice_category, and immutable reclassifications[] history.

ALTER TABLE voice_evidence
  ADD COLUMN IF NOT EXISTS metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
