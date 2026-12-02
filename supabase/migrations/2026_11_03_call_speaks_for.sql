-- Speaking for another company (GET-1147): when someone on our team speaks as part of a company that
-- isn't this workspace's own ("our pipeline at X"), the relationship read names it and keeps the
-- verbatim quote, checked against the call in code. The memory layer's live file learns the person's
-- other businesses from these rows (GET-1152, GET-1153). Nullable: most calls have none.
-- Idempotent.

alter table public.call_relationships add column if not exists speaks_for text;
alter table public.call_relationships add column if not exists speaks_for_quote text;
