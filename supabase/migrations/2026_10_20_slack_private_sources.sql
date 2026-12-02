-- Preserve public-only consent for existing sources, even after a channel converts.
alter table public.slack_ingestion_sources
  add column channel_visibility text not null default 'public'
  check (channel_visibility in ('public', 'private'));
