-- Note claims are found by prefix, property LIKE 'note.%' (GET-1794). The old index matched the range
-- property >= 'note.' AND property < 'note/', which only holds under C collation: a self-hosted
-- database on en_US.utf8 ignores the punctuation, so the range matched no note and every transcript
-- read as empty. The readers now say LIKE, like the other note indexes, and this index matches them.
CREATE INDEX IF NOT EXISTS claims_note_source_ref_like_idx ON public.claims USING btree (workspace_id, ((value -> 'metadata') ->> 'source_ref'))
  WHERE property LIKE 'note.%' AND invalid_at IS NULL;
DROP INDEX IF EXISTS public.claims_note_source_ref_idx;
