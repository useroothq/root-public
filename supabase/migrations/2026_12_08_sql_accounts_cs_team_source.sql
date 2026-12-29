-- The SQL accounts view gets each account's CS team size (GET-1858) and where the customer came from
-- (GET-1857), so a query can set wins against the written ICP and group them by source. Three columns at
-- the end, after the ones the view already has (a view's columns only ever grow at the end):
--   cs_team_size        people in their Customer Success team, as a call or an email stated it: the number,
--                       or the middle of a range; the newest statement no member kept private
--   acquisition_source  how the customer first came to us, from the EARLIEST statement no member kept
--                       private: founder_network, partner, referral, inbound_trial, inbound, outbound, event
--   acquisition_via     who brought them, when said: the partner's or the introducer's name
-- Read from the `cs_team_size` and `acquisition_source` state observations the reader files
-- (engineV2/csTeam.mjs, engineV2/dealSource.mjs). The win/loss report's wins_by_source also falls back to
-- the first touch; this column is only what was said, so a blank is "nothing said".
--
-- Same build as 2026_12_07_sql_accounts_headcount.sql, whose columns it keeps as they are. Safe to re-run.
-- scripts/check-schema-baseline.sh keeps this file whole after that one, like it.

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
       'order by o.observed_at desc limit 1) as headcount_source, '
    || '(select case pg_catalog.jsonb_typeof(o.value) when ''number'' then pg_catalog.round((o.value #>> ''{}'')::numeric)::integer '
       'when ''object'' then pg_catalog.round(((o.value ->> ''min'')::numeric + (o.value ->> ''max'')::numeric) / 2)::integer end '
       'from public.observations o where o.workspace_id = m.workspace_id and o.entity_id = m.entity_id '
       'and o.property = ''cs_team_size'' and o.kind = ''state'' and o.owner_user_id is null '
       'order by o.observed_at desc, o.id desc limit 1) as cs_team_size, '
    || '(select o.value ->> ''channel'' from public.observations o where o.workspace_id = m.workspace_id and o.entity_id = m.entity_id '
       'and o.property = ''acquisition_source'' and o.kind = ''state'' and o.owner_user_id is null '
       'order by o.observed_at asc, o.id asc limit 1) as acquisition_source, '
    || '(select o.value ->> ''via'' from public.observations o where o.workspace_id = m.workspace_id and o.entity_id = m.entity_id '
       'and o.property = ''acquisition_source'' and o.kind = ''state'' and o.owner_user_id is null and o.value ->> ''via'' is not null '
       'order by o.observed_at asc, o.id asc limit 1) as acquisition_via';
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
