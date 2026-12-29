-- The SQL accounts view gets each account's headcount (GET-1838), so a query can group won and lost
-- deals by company size. Four columns at the end, after the ones the view already has (a view's columns
-- only ever grow at the end):
--   headcount         how many people work there: the number, or the middle of a range
--   headcount_min     the low end of a range, or the number
--   headcount_max     the high end of a range, or the number
--   headcount_source  where the newest value came from: conversation (a call or an email), hubspot, ...
-- Read from the `headcount` claim Root derives from what calls and emails state and the CRM's employee
-- count, as the view's owner, for the rows the reader's book already lets it see. A headcount kept private
-- to one member is never the source shown.
--
-- Same build as 2026_12_01_root_branding.sql's views: the model view inlined, cut to one workspace, with
-- its visibility check. Safe to re-run. scripts/check-schema-baseline.sh keeps this file whole after that
-- one, like it, because the schema dump covers public only.
do $$
declare
  old_path text := pg_catalog.current_setting('search_path');
  def      text;
  hc       text := '(select %s from public.claims c where c.workspace_id = m.workspace_id and c.entity_id = m.entity_id '
                   'and c.property = ''headcount'' and c.invalid_at is null limit 1)';
  num      text := '(c.value #>> ''{}'')::numeric';
  cols     text;
begin
  perform pg_catalog.set_config('search_path', '', true);
  cols := 'crm_id, entity_id, name, domain, industry, city, country, phone, lifecycle_stage, owner_id, created_at, updated_at, archived, properties, synced_at, '
    || pg_catalog.format(hc, pg_catalog.format(
         'case pg_catalog.jsonb_typeof(c.value) when ''number'' then pg_catalog.round(%s)::integer '
         'when ''object'' then pg_catalog.round(((c.value ->> ''min'')::numeric + (c.value ->> ''max'')::numeric) / 2)::integer end', num))
    || ' as headcount, '
    || pg_catalog.format(hc, pg_catalog.format(
         'case pg_catalog.jsonb_typeof(c.value) when ''number'' then pg_catalog.round(%s)::integer '
         'when ''object'' then pg_catalog.round((c.value ->> ''min'')::numeric)::integer end', num))
    || ' as headcount_min, '
    || pg_catalog.format(hc, pg_catalog.format(
         'case pg_catalog.jsonb_typeof(c.value) when ''number'' then pg_catalog.round(%s)::integer '
         'when ''object'' then pg_catalog.round((c.value ->> ''max'')::numeric)::integer end', num))
    || ' as headcount_max, '
    || '(select o.source from public.observations o where o.workspace_id = m.workspace_id and o.entity_id = m.entity_id '
       'and o.property = ''headcount'' and o.kind = ''state'' and o.owner_user_id is null '
       'order by o.observed_at desc limit 1) as headcount_source';
  def := pg_catalog.rtrim(pg_catalog.pg_get_viewdef('public.model_accounts'::regclass), E'; \n');
  def := pg_catalog.replace(def, 'public.crm_raw_entity(', 'root_sql_private.entity(');
  if pg_catalog.strpos(def, 'crm_raw_entity(') > 0 then
    raise exception 'root_sql.accounts: the model view calls crm_raw_entity in a form this file does not expect';
  end if;
  execute pg_catalog.format(
    'create or replace view root_sql.accounts with (security_barrier) as select %s from (%s) m where m.workspace_id = root_sql.workspace() and root_sql_private.sees(m.entity_id)',
    cols, def);
  perform pg_catalog.set_config('search_path', old_path, true);
end $$;

revoke all on root_sql.accounts from public, anon, authenticated, service_role;
grant select on root_sql.accounts to root_sql_reader;
