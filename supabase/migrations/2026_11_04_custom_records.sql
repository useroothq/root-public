-- Custom data model 3 (GET-1115): records of a workspace's own objects. A record is an entity like
-- a company or a person, of type 'record', and `object` names which of the workspace's objects it
-- is (object_definitions.key). Its name and values are claims (name, field.<key>), so the agent,
-- the history and the links work for it as they do for companies and people.
--
-- Links between records (GET-1114) are rows in relationships with type 'link:<link key>'.
-- Unlinking sets valid_to; nothing is deleted. Additive and safe to re-run.

alter table public.entities add column if not exists object text;

alter table public.entities drop constraint if exists entities_type_check;
alter table public.entities add constraint entities_type_check
  check (type = any (array['person'::text, 'company'::text, 'deal'::text, 'workspace'::text, 'record'::text]));

alter table public.entities drop constraint if exists entities_record_object_check;
alter table public.entities add constraint entities_record_object_check
  check ((type = 'record') = (object is not null));

create index if not exists entities_records_by_object
  on public.entities (workspace_id, object) where type = 'record';

create index if not exists relationships_links_from
  on public.relationships (workspace_id, from_entity_id) where type like 'link:%';
create index if not exists relationships_links_to
  on public.relationships (workspace_id, to_entity_id) where type like 'link:%';
