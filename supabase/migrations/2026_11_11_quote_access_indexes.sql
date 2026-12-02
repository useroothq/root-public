-- GET-1269: who may read a quote is decided by its call or email thread, looked up on every read.
-- These two lookups (a call's notes by source_ref, an email thread's messages by thread_id) had no
-- index and scanned the workspace. A timeout there fails closed and hides the owner's own words.

CREATE INDEX IF NOT EXISTS claims_note_source_ref_idx
  ON public.claims (workspace_id, ((value -> 'metadata') ->> 'source_ref'))
  WHERE property >= 'note.' AND property < 'note/' AND invalid_at IS NULL;

CREATE INDEX IF NOT EXISTS observations_email_thread_id_idx
  ON public.observations (workspace_id, ((raw ->> 'thread_id')))
  WHERE property IN ('interaction.email_sent', 'interaction.email_received');
