-- GET-1518: what a company already has written down, handed over at "Create your Brain". A research run
-- keeps the links the person pasted (Notion, Google Docs, any page), { "links": ["https://..."] }; the
-- worker reads them first, next to the website. The connected repo needs nothing new here: its markdown
-- is already in workspace_context_files (GET-1037). Until this is applied a run starts without the links.
-- Additive and safe to re-run. Needs 2026_11_24_brain_setup.sql.
alter table public.brain_setup_runs add column if not exists sources jsonb not null default '{}'::jsonb;
