-- Claims are found by prefix: property LIKE 'note.%', 'action_item.%' (GET-1798). A half-open range
-- (property >= 'note.' AND property < 'note/') only holds under C collation, and a self-hosted
-- database collated en_US.utf8 matched nothing with it. A plain btree on property cannot serve a
-- prefix LIKE unless the database collation is C (GET-396). text_pattern_ops compares bytes, so these
-- indexes serve the LIKE under any collation.
--
-- On a large Cloud database run each CREATE INDEX with CONCURRENTLY, outside a transaction.
CREATE INDEX IF NOT EXISTS claims_ws_property_pattern ON public.claims USING btree (workspace_id, property text_pattern_ops);
-- The task-closure sweep names no workspace: a small index of live tasks alone.
CREATE INDEX IF NOT EXISTS claims_live_action_items ON public.claims USING btree (property text_pattern_ops)
  WHERE property LIKE 'action_item.%' AND invalid_at IS NULL;
