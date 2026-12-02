-- The memory layer: "not on file" (GET-1152, review noise; follow-up to 2026_11_03_memory_cold_start.sql).
--
-- An Unresolved mention the later pass found no candidate for at all ("my parents", a name nobody
-- has a record for) is not a question anyone can answer. It is flagged not_on_file: it stays
-- Unresolved and open, so every later pass (nightly, the end of a backfill) checks it again and
-- clears the flag the moment a record with a matching name, domain or alias appears. While flagged
-- it is quiet: never in Review, never grouped, never counted in "to review".
--
-- One column, set and cleared by packages/core/src/memory/pending.ts (setNotOnFile). A re-read of the
-- source writes fresh rows, which start unflagged until the next pass looks.
--
-- Re-runnable.

ALTER TABLE public.memory_mentions ADD COLUMN IF NOT EXISTS not_on_file boolean NOT NULL DEFAULT false;

-- What Review and the counts read: an owner's open mentions that are on file.
CREATE INDEX IF NOT EXISTS memory_mentions_review_idx
  ON public.memory_mentions (workspace_id, owner_user_id, tier)
  WHERE tier IN ('probably', 'unresolved') AND NOT not_on_file;
