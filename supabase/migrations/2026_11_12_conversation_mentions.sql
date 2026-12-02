-- GET-1270 follow-up: the names a conversation mentions (companies, competitors, tools), as said,
-- with a comparable key. A name is shown as a competitor only when the workspace tracks it in
-- Intelligence → Competitors (and has not marked it "not a competitor"), decided at read time, so the
-- reader's own guess that something is a competitor no longer becomes a tag. Additive, safe to re-run.
begin;
alter table public.conversations add column if not exists mentions jsonb not null default '[]'::jsonb;  -- [{ name, key, what }]
commit;
