-- GET-1616: read-only SQL over a workspace's own warehouse tables (the model layer, GET-1615).
--
-- Cloud is one Postgres for every workspace, and the SQL text comes from a customer or their agent.
-- The API refuses anything that is not one SELECT over the views below (packages/core/src/sql/
-- validate.ts), but nothing here relies on that. On its own, the database makes sure the text:
--
--   reads only the six northstar_sql views, and only its own workspace's rows in them
--     The views read the base tables as their owner and keep only the scoped workspace's rows
--     (security_barrier, so no user function sees a row before that filter). The query runs as
--     northstar_sql_reader, which may select those views and nothing else. Every relation the
--     plan touches must be one the views are built on; anything else (a catalog table, say) is
--     refused before the query runs.
--   cannot widen its access
--     It runs inside a SECURITY DEFINER function owned by the reader role, where Postgres refuses
--     to change role or session authorization at all. The workspace is a row written by the
--     caller for this transaction only (sql_scopes), not a setting the query could change.
--   cannot call an unsafe function
--     A SECURITY DEFINER function the reader could call by name would run as its owner. This file
--     takes PUBLIC's EXECUTE off every such function in public, and every call first checks that
--     the reader can still call none outside a short allowlist; if it can, SQL access refuses to run.
--   cannot write, or leave anything behind
--     The text runs as a subquery through a cursor (one statement only; no data-modifying WITH),
--     the reader holds no write privilege, and every call ends by rolling back everything it did:
--     the scope row, any setting the query changed, anything it wrote. Session advisory locks,
--     which a rollback keeps, are released.
--   cannot read the request's secrets
--     PostgREST puts the request's headers and claims in settings. Those are cleared for the query.
--   cannot run long or return without bound
--     A row limit (5,000 at most) and a cap on the result's size. The statement timeout is set too;
--     see the note at run_readonly_sql for what it can and cannot do inside one call.
--
-- Raw tables (crm_raw_records, crm_raw_property_history) are not exposed: raw engagement rows hold
-- email and call bodies, which stay behind the message privacy rules. Email subjects are blanked.
--
-- Needs the model layer (2026_11_27_crm_warehouse_model.sql) first. Re-run this file after changing
-- a model view: the views here copy the model views' definitions when they are created.
-- Safe to re-run.

create schema if not exists northstar_sql;
create schema if not exists northstar_sql_private;
revoke all on schema northstar_sql, northstar_sql_private from public;

-- ── the reader role ──────────────────────────────────────────────────────────
-- No login, no inheritance, member of nothing. The migration role joins it so it can hand the role
-- the two functions below (ALTER ... OWNER needs that on Postgres 16+).
do $$
begin
  if not exists (select from pg_catalog.pg_roles where rolname = 'northstar_sql_reader') then
    create role northstar_sql_reader nologin noinherit nosuperuser nocreatedb nocreaterole nobypassrls;
  end if;
end $$;
grant northstar_sql_reader to current_user;

-- ── the scope: which workspace this transaction reads ────────────────────────
-- Written by run_readonly_sql for its own transaction id and rolled back before it returns, so no
-- other transaction ever sees a row. RLS on and no policies; only the definer functions touch it.
create table if not exists public.sql_scopes (
  txid         bigint      primary key,
  workspace_id uuid        not null,
  created_at   timestamptz not null default now()
);
alter table public.sql_scopes enable row level security;
revoke all on public.sql_scopes from public, anon, authenticated, service_role;

-- The workspace the current transaction may read, or null. On a direct read-only connection (self-host,
-- docs/data-model.md) there is no scope row; there, and only for the northstar_sql_login role on an
-- instance with exactly one workspace, it is that workspace. Anything else: null, so zero rows.
create or replace function northstar_sql.workspace() returns uuid
language plpgsql stable security definer set search_path = '' as $$
declare
  ws uuid;
  tx bigint := pg_catalog.txid_current_if_assigned();
begin
  if tx is not null then
    select s.workspace_id into ws from public.sql_scopes s where s.txid = tx;
    if ws is not null then return ws; end if;
  end if;
  if session_user::text = 'northstar_sql_login' then
    select min(w.id::text)::uuid into ws from public.workspaces w having count(*) = 1;
    return ws;
  end if;
  return null;
end $$;
revoke all on function northstar_sql.workspace() from public, anon, authenticated, service_role;

-- crm_raw_entity runs as the caller inside the model views. The reader may not read the identifier
-- tables, so it runs as its owner from here on, and while a SQL scope is set it resolves only that
-- workspace's records (the reader could otherwise call it with another workspace's id). Nothing
-- changes for the app: with no scope, workspace() is null and the guard is true.
create or replace function public.crm_raw_entity(ws uuid, id_kind text, id_value text) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(e.merged_into, e.id)
  from public.entity_identifiers i
  join public.entities e on e.id = i.entity_id
  where i.workspace_id = ws and i.kind = id_kind and i.value = lower(id_value) and i.status = 'active'
    and ws = coalesce(northstar_sql.workspace(), ws)
  order by i.last_seen_at desc
  limit 1
$$;

-- ── the views ────────────────────────────────────────────────────────────────
-- Each is a model view's definition inlined (so its tables are read as this view's owner; a view
-- that merely referenced the security_invoker model view would check them as the reader), cut to
-- one workspace, without workspace_id and provider.
do $$
declare
  old_path text := pg_catalog.current_setting('search_path');
  def      text;
  spec     record;
begin
  -- Fully qualified definitions, whatever the session's search_path.
  perform pg_catalog.set_config('search_path', '', true);
  for spec in
    select * from (values
      ('accounts', 'public.model_accounts',
       'crm_id, entity_id, name, domain, industry, city, country, phone, lifecycle_stage, owner_id, created_at, updated_at, archived, properties, synced_at'),
      ('people', 'public.model_people',
       'crm_id, entity_id, email, first_name, last_name, name, job_title, company_name, phone, lifecycle_stage, lead_status, owner_id, created_at, updated_at, archived, properties, synced_at'),
      ('deals', 'public.model_deals',
       'crm_id, entity_id, name, amount, currency, pipeline_id, stage_id, stage_label, stage, close_date, opened_at, lost_reason, won_reason, owner_id, account_entity_id, created_at, updated_at, archived, properties, synced_at'),
      -- An email's subject is message content: blank it like the body.
      ('activities', 'public.model_activities',
       'crm_id, type, occurred_at, ended_at, case when m.type = ''email'' then null else m.title end as title, direction, status, duration_ms, owner_id, created_at, updated_at, archived, synced_at'),
      ('deal_stage_history', 'public.model_deal_stage_history',
       'deal_crm_id, deal_entity_id, stage_id, stage_label, stage, changed_at, source_type')
    ) as v(name, model, cols)
  loop
    def := pg_catalog.rtrim(pg_catalog.pg_get_viewdef(spec.model::regclass), E'; \n');
    execute pg_catalog.format(
      'create or replace view northstar_sql.%I with (security_barrier) as select %s from (%s) m where m.workspace_id = northstar_sql.workspace()',
      spec.name, spec.cols, def);
  end loop;
  perform pg_catalog.set_config('search_path', old_path, true);
end $$;

-- One row per sync run. The error text stays out (a provider's message can carry anything); the count
-- of errors is enough to see that a run failed.
create or replace view northstar_sql.sync_runs with (security_barrier) as
select r.id, r.trigger, r.tier, r.since, r.status, r.started_at, r.finished_at, r.counts, r.warnings,
       r.truncated, r.raw_records, pg_catalog.jsonb_array_length(r.errors) as error_count
from public.crm_sync_runs r
where r.workspace_id = northstar_sql.workspace();

-- ── what the reader may do: select the six views, nothing else ───────────────
revoke all on all tables in schema northstar_sql from public, anon, authenticated, service_role;
grant usage on schema northstar_sql to northstar_sql_reader;
grant select on northstar_sql.accounts, northstar_sql.people, northstar_sql.deals, northstar_sql.activities,
  northstar_sql.deal_stage_history, northstar_sql.sync_runs to northstar_sql_reader;
-- The views call these as the reader: two parse text, one resolves an id (scoped, above).
grant execute on function northstar_sql.workspace(), public.crm_raw_ts(text), public.crm_raw_num(text),
  public.crm_raw_entity(uuid, text, text) to northstar_sql_reader;

-- ── PUBLIC's EXECUTE off SECURITY DEFINER functions in public ────────────────
-- Postgres lets PUBLIC execute a new function, and every role (the reader too) can use schema public.
-- A SECURITY DEFINER function there that PUBLIC can execute runs as its owner for anyone who names it.
-- Take PUBLIC off each one; the API roles get it directly so nothing they call changes.
do $$
declare f record;
begin
  for f in
    select p.oid::regprocedure as fn
    from pg_catalog.pg_proc p
    join pg_catalog.pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prosecdef
      and (p.proacl is null or exists (select 1 from pg_catalog.aclexplode(p.proacl) a where a.grantee = 0 and a.privilege_type = 'EXECUTE'))
      and not exists (select 1 from pg_catalog.pg_depend d where d.objid = p.oid and d.classid = 'pg_catalog.pg_proc'::regclass and d.deptype = 'e')
  loop
    execute pg_catalog.format('revoke execute on function %s from public', f.fn);
    execute pg_catalog.format('grant execute on function %s to anon, authenticated, service_role', f.fn);
  end loop;
end $$;

-- ── the check every call makes first ─────────────────────────────────────────
-- What the reader could reach beyond the six views: a definer function or a remote-call function it
-- can execute by name, a table it can select, a role it is in, superuser or BYPASSRLS. Empty is safe.
create or replace function public.sql_access_unsafe_grants() returns setof text
language sql stable security definer set search_path = '' as $$
  with reader as (select r.oid, r.rolsuper, r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = 'northstar_sql_reader'),
  usable as (
    select n.oid, n.nspname from pg_catalog.pg_namespace n, reader
    where n.nspname not in ('pg_catalog', 'information_schema') and n.nspname !~ '^pg_(toast|temp)'
      and pg_catalog.has_schema_privilege(reader.oid, n.oid, 'USAGE')
  )
  select 'the reader role is a superuser or bypasses row level security' from reader where reader.rolsuper or reader.rolbypassrls
  union all
  select 'the reader role is a member of ' || pg_catalog.quote_ident(g.rolname)
  from pg_catalog.pg_auth_members m join reader on m.member = reader.oid join pg_catalog.pg_roles g on g.oid = m.roleid
  union all
  select 'the reader can execute ' || p.oid::regprocedure::text
  from pg_catalog.pg_proc p join usable u on u.oid = p.pronamespace, reader
  where (p.prosecdef or p.proname ~ '^(dblink|http)' or u.nspname = 'net')
    and pg_catalog.has_function_privilege(reader.oid, p.oid, 'EXECUTE')
    and p.oid not in ('northstar_sql.workspace()'::regprocedure, 'public.crm_raw_entity(uuid,text,text)'::regprocedure)
  union all
  select 'the reader can read ' || c.oid::regclass::text
  from pg_catalog.pg_class c join usable u on u.oid = c.relnamespace, reader
  where c.relkind in ('r', 'v', 'm', 'f', 'p') and u.nspname <> 'northstar_sql'
    and pg_catalog.has_any_column_privilege(reader.oid, c.oid, 'SELECT')
$$;
revoke all on function public.sql_access_unsafe_grants() from public, anon, authenticated;
grant execute on function public.sql_access_unsafe_grants() to service_role;

-- ── the two steps that run as the reader ─────────────────────────────────────
-- Owned by the reader and SECURITY DEFINER, so the query runs as the reader and Postgres refuses
-- SET ROLE / set_config('role', ...) inside it. In a schema the reader cannot use, so the query
-- cannot call them itself to run text nobody checked. Through a cursor: a cursor opens exactly one
-- statement.
create or replace function northstar_sql_private.plan(wrapped text) returns jsonb
language plpgsql volatile security definer set search_path = northstar_sql, pg_catalog, pg_temp as $$
declare c refcursor; p json;
begin
  open c for execute 'explain (verbose, format json) ' || wrapped;
  fetch c into p;
  close c;
  return p::jsonb;
end $$;

create or replace function northstar_sql_private.exec(wrapped text) returns json
language plpgsql volatile security definer set search_path = northstar_sql, pg_catalog, pg_temp as $$
declare c refcursor; out json;
begin
  open c for execute wrapped;
  fetch c into out;
  close c;
  return out;
end $$;

revoke all on function northstar_sql_private.plan(text), northstar_sql_private.exec(text) from public, anon, authenticated, service_role;
grant execute on function northstar_sql_private.plan(text), northstar_sql_private.exec(text) to current_user;
-- A new owner needs CREATE on the schema for the hand-over (unless a superuser applies this); it does
-- not keep it.
grant create on schema northstar_sql_private to northstar_sql_reader;
alter function northstar_sql_private.plan(text) owner to northstar_sql_reader;
alter function northstar_sql_private.exec(text) owner to northstar_sql_reader;
revoke create on schema northstar_sql_private from northstar_sql_reader;

-- ── the entry point ──────────────────────────────────────────────────────────
-- run_readonly_sql(ws, query, row_limit) -> json: { columns, rows (arrays, in column order), truncated }
-- or { error: { sqlstate, message } }. The service role only.
--
-- Timeout: Postgres arms statement_timeout when a statement starts, so the value set inside this
-- call does not shorten the call it is in. What stops a long query on Cloud is the per-request
-- statement timeout PostgREST runs every call under; the API also stops waiting.
create or replace function public.run_readonly_sql(ws uuid, query text, row_limit integer default 1000)
returns json
language plpgsql volatile security definer
set search_path = ''
as $$
declare
  lim       integer := least(greatest(coalesce(row_limit, 1000), 1), 5000);
  unsafe    text;
  wrapped   text;
  plan      jsonb;
  outside   text;
  result    json;
  setting   text;
  err_state text;
  err_msg   text;
begin
  if ws is null or query is null or pg_catalog.btrim(query) = '' then
    return pg_catalog.json_build_object('error', pg_catalog.json_build_object('sqlstate', '22023', 'message', 'A workspace and a query are required.'));
  end if;
  if pg_catalog.octet_length(query) > 100000 then
    return pg_catalog.json_build_object('error', pg_catalog.json_build_object('sqlstate', '54000', 'message', 'The query is too long.'));
  end if;

  select pg_catalog.string_agg(u, '; ') into unsafe from public.sql_access_unsafe_grants() u;
  if unsafe is not null then
    raise warning 'SQL access refused: %', unsafe;   -- for the server log; the caller gets the short answer
    return pg_catalog.json_build_object('error', pg_catalog.json_build_object('sqlstate', 'NSQ09',
      'message', 'SQL access is switched off on this database until its grants are fixed.'));
  end if;

  -- The text sits alone on its lines inside one subquery: a trailing -- comment cannot swallow the
  -- limit, and a second statement or a data-modifying WITH is not valid there.
  wrapped := pg_catalog.format(
    E'with r as (select * from (\n%s\n) q limit %s)\n'
    'select pg_catalog.json_build_object('
    '''columns'', (select coalesce(pg_catalog.json_agg(e.key), ''[]''::json) from pg_catalog.json_each((select pg_catalog.to_json(r1) from r r1 limit 1)) e), '
    '''rows'', (select coalesce(pg_catalog.json_agg((select coalesce(pg_catalog.json_agg(e.value), ''[]''::json) from pg_catalog.json_each(pg_catalog.to_json(r2)) e)), ''[]''::json) from (select * from r limit %s) r2), '
    '''truncated'', (select count(*) > %s from r))',
    query, lim + 1, lim, lim);

  begin
    -- Everything in this block is rolled back at its end (NSQ00 below), whatever the query did.
    reset all;                                          -- the request's settings: headers, claims
    perform pg_catalog.set_config('search_path', '', true);
    for setting in
      select distinct pg_catalog.split_part(c, '=', 1)
      from pg_catalog.pg_db_role_setting s, pg_catalog.unnest(s.setconfig) c
      where pg_catalog.split_part(c, '=', 1) like '%.%'
      union
      select unnest(array['request.headers', 'request.cookies', 'request.jwt.claims', 'request.jwt.claim.role',
        'request.jwt.claim.sub', 'request.jwt.claim.email', 'request.header.authorization', 'request.header.apikey',
        'request.header.cookie', 'request.method', 'request.path', 'app.settings.jwt_secret', 'app.settings.jwt_exp',
        'app.settings.service_role_key', 'pgrst.jwt_secret'])
    loop
      begin
        perform pg_catalog.set_config(setting, '', true);
      exception when others then null;                  -- a setting it may not change is not one a role can read either
      end;
    end loop;
    perform pg_catalog.set_config('standard_conforming_strings', 'on', true);  -- parse the text the way the API did
    perform pg_catalog.set_config('statement_timeout', '10s', true);
    perform pg_catalog.set_config('lock_timeout', '2s', true);

    insert into public.sql_scopes (txid, workspace_id) values (pg_catalog.txid_current(), ws)
      on conflict (txid) do update set workspace_id = excluded.workspace_id;

    -- Every table the plan reads must be one the six views are built on.
    plan := northstar_sql_private.plan(wrapped);
    with used as (
      select distinct x->>'Schema' as sch, x->>'Relation Name' as rel
      from pg_catalog.jsonb_path_query(plan, 'strict $.**') x
      where pg_catalog.jsonb_typeof(x) = 'object' and x ? 'Relation Name'
    ), allowed as (
      select n.nspname, c.relname
      from pg_catalog.pg_depend d
      join pg_catalog.pg_rewrite rw on rw.oid = d.objid
      join pg_catalog.pg_class v on v.oid = rw.ev_class
      join pg_catalog.pg_namespace vn on vn.oid = v.relnamespace and vn.nspname = 'northstar_sql'
      join pg_catalog.pg_class c on c.oid = d.refobjid
      join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where d.classid = 'pg_catalog.pg_rewrite'::regclass and d.refclassid = 'pg_catalog.pg_class'::regclass
    )
    select pg_catalog.string_agg(pg_catalog.format('%I.%I', u.sch, u.rel), ', ' order by u.sch, u.rel) into outside
    from used u where not exists (select 1 from allowed a where a.nspname = u.sch and a.relname = u.rel);
    if outside is not null then
      raise exception using errcode = 'NSQ02',
        message = pg_catalog.format('SQL access reads only the warehouse views; this query reads %s.', outside);
    end if;

    result := northstar_sql_private.exec(wrapped);
    raise exception using errcode = 'NSQ00';
  exception
    when sqlstate 'NSQ00' then null;
    when query_canceled then
      err_state := '57014';
      err_msg := 'The query ran past the time limit and was stopped.';
    when others then
      get stacked diagnostics err_state = returned_sqlstate, err_msg = message_text;
  end;
  perform pg_catalog.pg_advisory_unlock_all();

  if err_state is not null then
    return pg_catalog.json_build_object('error', pg_catalog.json_build_object('sqlstate', err_state, 'message', err_msg));
  end if;
  if pg_catalog.octet_length(result::text) > 16 * 1024 * 1024 then
    return pg_catalog.json_build_object('error', pg_catalog.json_build_object('sqlstate', 'NSQ03',
      'message', 'The result is larger than 16 MB. Select fewer columns or rows.'));
  end if;
  return result;
end $$;
revoke all on function public.run_readonly_sql(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.run_readonly_sql(uuid, text, integer) to service_role;

-- What the apply leaves the reader able to reach, for the person applying this. Empty is right.
do $$
declare u text;
begin
  for u in select * from public.sql_access_unsafe_grants() loop
    raise warning 'SQL access will refuse to run until this is fixed: %', u;
  end loop;
end $$;
