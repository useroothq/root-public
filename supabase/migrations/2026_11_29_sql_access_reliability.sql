-- GET-1650: SQL access reliability. What real workspaces in different markets broke, each one proven
-- on PGlite (Postgres 16) before this file was written:
--
--   crm_raw_num   stripped every comma, so a decimal comma read ten or ten thousand times off ("24,5" was
--                 245, "24.000,50" was 24.0005), and "NaN" or "Infinity" became a number that turned
--                 every sum it touched into NaN. Now: plain numbers and thousands commas in their places
--                 (1,234.56); anything else is null rather than a guess.
--   crm_raw_ts    read 12-digit epoch milliseconds (any date before 2001-09-09) as seconds, in the year
--                 31969; read "now", "today" and "infinity" as times; guessed day or month first for
--                 "01/11/2026" from the session's DateStyle; and read a time with no zone in the
--                 session's time zone. Now: ISO 8601 or epoch only, milliseconds from 100,000,000,000
--                 up, and a time with no zone is UTC whatever the session says.
--   run_readonly_sql  an empty result came back with no column names (they were read off the first row),
--                 and a number past 2^53 (a bigint id, a big sum in a small currency unit) lost digits
--                 in every JSON client. Now the columns are always named and such a number is a string.
--                 A query also runs in UTC (and ISO date output) whatever the database's defaults.
--
-- Nothing here widens what a query can reach: the views, the reader role, the checks and the grants are
-- untouched, and run_readonly_sql is the 2026_11_28_sql_access_per_person.sql function with only its
-- result shaping changed. The views call the two parsers by reference, so they pick up the new bodies
-- without being recreated.
--
-- Needs 2026_11_28_sql_access_per_person.sql first. Safe to re-run. Re-running an earlier file after
-- this one puts back that file's versions (still safe, only less exact); then re-run this one.

-- A provider's text as a number, or null when it is not plainly one.
create or replace function public.crm_raw_num(v text) returns numeric
language plpgsql immutable as $$
declare
  t text := pg_catalog.btrim(v);
begin
  if t is null or t = '' then return null; end if;
  -- Thousands commas only where they belong (1,234.56). A decimal comma (24,5 or 24.000,50) is not guessed.
  if t ~ '^[+-]?\d{1,3}(,\d{3})+(\.\d*)?$' then t := pg_catalog.replace(t, ',', ''); end if;
  -- Digits, a point, an exponent. Not NaN or Infinity, which numeric accepts and which poison a sum.
  if t !~ '^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d{1,4})?$' then return null; end if;
  return t::numeric;
exception when others then return null;
end $$;

-- A provider's text as a time, or null when it is not one. HubSpot sends ISO 8601 and, for some
-- properties, epoch milliseconds.
create or replace function public.crm_raw_ts(v text) returns timestamptz
language plpgsql stable as $$
declare
  t text := pg_catalog.btrim(v);
  n numeric;
begin
  if t is null or t = '' then return null; end if;
  -- Epoch: milliseconds from 100,000,000,000 up (1973-03-03 on), seconds below.
  if t ~ '^\d{10,13}$' then
    n := t::numeric;
    return pg_catalog.to_timestamp((case when n >= 100000000000 then n / 1000 else n end)::double precision);
  end if;
  -- ISO 8601 only: a date, then an optional time and zone. "01/11/2026" is not guessed (day or month
  -- first?), and the words Postgres reads as times (now, today, infinity) are not times.
  if t !~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?)?\s*([Zz]|[+-]\d{2}(:?\d{2})?)?$' then return null; end if;
  -- No zone: UTC, the same for every session.
  if t !~ '([Zz]|[+-]\d{2}(:?\d{2})?)$' or t ~ '^\d{4}-\d{2}-\d{2}$' then t := t || ' UTC'; end if;
  return t::timestamptz;
exception when others then return null;
end $$;

revoke all on function public.crm_raw_ts(text), public.crm_raw_num(text) from public, anon, authenticated;
grant execute on function public.crm_raw_ts(text), public.crm_raw_num(text) to service_role, northstar_sql_reader;

-- run_readonly_sql: as in 2026_11_28_sql_access_per_person.sql, with the result shaping above.
create or replace function public.run_readonly_sql(ws uuid, query text, row_limit integer default 1000,
  member uuid default null, book uuid[] default null, hidden uuid[] default null)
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
  -- Every view must apply its visibility check. Re-running
  -- 2026_11_28_sql_access.sql puts back the views without them; then nothing runs until this file is
  -- re-run, rather than a member reading the whole workspace.
  select pg_catalog.string_agg(v.relname, ', ') into unsafe
  from pg_catalog.pg_class v join pg_catalog.pg_namespace n on n.oid = v.relnamespace and n.nspname = 'northstar_sql'
  where v.relkind = 'v' and not exists (
    select 1 from pg_catalog.pg_rewrite rw join pg_catalog.pg_depend d on d.objid = rw.oid and d.classid = 'pg_catalog.pg_rewrite'::regclass
    where rw.ev_class = v.oid and d.refclassid = 'pg_catalog.pg_proc'::regclass
      and d.refobjid in ('northstar_sql_private.sees(uuid)'::regprocedure, 'northstar_sql_private.whole()'::regprocedure));
  if unsafe is not null then
    raise warning 'SQL access refused: no visibility check on %', unsafe;
    return pg_catalog.json_build_object('error', pg_catalog.json_build_object('sqlstate', 'NSQ09',
      'message', 'SQL access is switched off on this database until its migrations are re-applied.'));
  end if;

  -- The text sits alone on its lines inside one subquery: a trailing -- comment cannot swallow the
  -- limit, and a second statement or a data-modifying WITH is not valid there. The columns are read
  -- from a row of nulls (a left join onto no rows), so an empty result still names them. A number a
  -- JSON client would round (past 2^53) goes out as a string.
  wrapped := pg_catalog.format(
    E'with r as (select * from (\n%s\n) q limit %s)\n'
    'select pg_catalog.json_build_object('
    '''columns'', (select coalesce(pg_catalog.json_agg(e.key), ''[]''::json) from pg_catalog.json_each((select pg_catalog.to_json(n) from (select q0.* from (select 1) d left join (select * from r limit 0) q0 on true) n)) e), '
    '''rows'', (select coalesce(pg_catalog.json_agg((select coalesce(pg_catalog.json_agg(case when pg_catalog.json_typeof(e.value) = ''number'' and pg_catalog.abs(e.value::text::numeric) > 9007199254740991 then pg_catalog.to_json(e.value::text) else e.value end), ''[]''::json) from pg_catalog.json_each(pg_catalog.to_json(r2)) e)), ''[]''::json) from (select * from r limit %s) r2), '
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
    perform pg_catalog.set_config('TimeZone', 'UTC', true);             -- date_trunc and friends: UTC, on any database
    perform pg_catalog.set_config('DateStyle', 'ISO, MDY', true);
    perform pg_catalog.set_config('IntervalStyle', 'postgres', true);
    perform pg_catalog.set_config('statement_timeout', '10s', true);
    perform pg_catalog.set_config('lock_timeout', '2s', true);

    -- The caller's scope: the workspace, whose book it is, and the book itself (null: the whole
    -- workspace) less anyone else's personal records. All of it is rolled back with the rest.
    insert into public.sql_scopes (txid, workspace_id, member_user_id, restricted)
      values (pg_catalog.txid_current(), ws, member, book is not null)
      on conflict (txid) do update set workspace_id = excluded.workspace_id,
        member_user_id = excluded.member_user_id, restricted = excluded.restricted;
    delete from public.sql_scope_ids i where i.txid = pg_catalog.txid_current();
    insert into public.sql_scope_ids (txid, kind, entity_id)
      select pg_catalog.txid_current(), 'book', b from pg_catalog.unnest(book) b where b is not null
      union
      select pg_catalog.txid_current(), 'hidden', h from pg_catalog.unnest(hidden) h where h is not null;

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

revoke all on function public.run_readonly_sql(uuid, text, integer, uuid, uuid[], uuid[]) from public, anon, authenticated;
grant execute on function public.run_readonly_sql(uuid, text, integer, uuid, uuid[], uuid[]) to service_role;

do $$
declare u text;
begin
  for u in select * from public.sql_access_unsafe_grants() loop
    raise warning 'SQL access will refuse to run until this is fixed: %', u;
  end loop;
end $$;
