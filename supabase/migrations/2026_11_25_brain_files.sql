-- GET-1410: the GTM Brain as markdown files. A brain file is a context file with a path under brain/
-- (brain/BRAIN.md, brain/competitors/attio.md, brain/people/<name>.md): the same rows, versions and
-- visibility as every other context file, no second store. Links between files are parsed on every
-- write into context_file_links (file -> path), which gives each file its backlinks. Suggested updates
-- (brain_proposals) become diffs to a file: the file as it stood (base_body), the changes, and the
-- file's next text (body).
--
-- The code moves each workspace in on its first read (packages/core/src/brain/files.mjs migrateBrain):
-- the About us file and the competitor pages get their paths in place, the old brain_items become
-- files with their history, open proposals get their diffs. brain_items and brain_item_versions are
-- kept and no longer written.
--
-- Service role only (the API and worker check membership and roles). Additive and safe to re-run.
begin;

alter table public.workspace_context_files add column if not exists path text;
create unique index if not exists workspace_context_files_path on public.workspace_context_files (workspace_id, path) where path is not null;
comment on column public.workspace_context_files.path is 'GET-1410: the file''s path in the GTM Brain (brain/...md), or null for a context file outside it.';

create table if not exists public.context_file_links (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  from_file_id uuid not null references public.workspace_context_files(id) on delete cascade,
  to_path text not null,
  label text,
  created_at timestamptz not null default now()
);
create index if not exists context_file_links_to on public.context_file_links (workspace_id, to_path);
create index if not exists context_file_links_from on public.context_file_links (from_file_id);
comment on table public.context_file_links is 'GET-1410: links between GTM Brain files, parsed from their markdown on every write. Backlinks of a file = rows whose to_path is its path.';
alter table public.context_file_links enable row level security;

alter table public.brain_proposals add column if not exists path text;
alter table public.brain_proposals add column if not exists base_body text;
alter table public.brain_proposals add column if not exists changes jsonb not null default '[]'::jsonb;
create unique index if not exists brain_proposals_open_path on public.brain_proposals (workspace_id, path) where status = 'proposed' and path is not null;
create index if not exists brain_proposals_path on public.brain_proposals (workspace_id, path, status);

commit;

notify pgrst, 'reload schema';
