// SQL access, the parser gate (GET-1616): one read-only SELECT over the warehouse views, plain
// built-in functions only. The database holds without this layer; these pin what it refuses before
// a query ever reaches the database, including the ways people try to get around it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateReadonlySql, SQL_VIEWS } from '../dist/sql/validate.js';

const ok = async (q) => {
  const r = await validateReadonlySql(q);
  assert.equal(r.ok, true, `expected to pass: ${q}\n  refused: ${r.reason}`);
  return r.statement;
};
const no = async (q, pattern) => {
  const r = await validateReadonlySql(q);
  assert.equal(r.ok, false, `expected a refusal: ${q}`);
  if (pattern) assert.match(r.reason, pattern, `${q}\n  reason: ${r.reason}`);
  return r.reason;
};

test('the views', () => {
  assert.deepEqual([...SQL_VIEWS], ['accounts', 'people', 'deals', 'activities', 'deal_stage_history', 'sync_runs', 'facts']);
});

test('the facts view (GET-1839) answers counting questions in one GROUP BY', async () => {
  await ok(`select account_name, count(distinct account_id) from facts
    where category in ('pain', 'objection') and said_at >= date_trunc('quarter', now()) group by 1 order by 2 desc`);
  await ok(`select competitor, count(distinct deal_id) from root_sql.facts
    where category = 'primary_reason' and deal_outcome = 'lost' group by 1`);
});

test('ordinary analytics queries pass', async () => {
  await ok(`select stage_label, count(*) as deals, sum(amount) as value
            from deals where stage not in ('closed_won', 'closed_lost') and not archived
            group by stage_label order by value desc nulls last`);
  await ok(`select name, amount, close_date::date - opened_at::date as days_to_close from deals where stage = 'closed_won' order by close_date desc`);
  await ok(`select trigger, status, started_at, finished_at, raw_records from sync_runs order by started_at desc limit 5`);
  await ok(`select a.name, count(d.*) filter (where d.stage = 'closed_won') as won
            from root_sql.accounts a left join deals d on d.account_entity_id = a.entity_id
            group by a.name having count(*) > 1`);
  await ok(`with open as (select * from deals where stage <> 'closed_won') select date_trunc('month', close_date) m, round(avg(amount), 2) from open group by 1`);
  await ok(`with a as (select 1 as x), b as (select x from a) select * from b`);
  await ok(`select properties->>'hs_priority' as priority, jsonb_typeof(properties) from deals`);
  await ok(`select extract(year from created_at), to_char(created_at, 'YYYY-MM'), age(now(), created_at), current_date from people`);
  await ok(`select trim(name), substring(name from 1 for 3), position('a' in name), lower(email) from people`);
  await ok(`select coalesce(stage_label, 'none'), nullif(stage, ''), greatest(amount, 0), case when amount > 1000 then 'big' else 'small' end from deals`);
  await ok(`select deal_crm_id, stage, changed_at, lag(stage) over (partition by deal_crm_id order by changed_at) from deal_stage_history`);
  await ok(`select * from deals where crm_id in (select deal_crm_id from deal_stage_history) and exists (select 1 from activities)`);
  await ok(`select interval '1 day', '2026-01-01'::timestamptz at time zone 'UTC', cast(amount as integer) from deals`);
  await ok(`select d from generate_series(date '2026-01-01', date '2026-03-01', interval '1 month') d`);
  await ok(`select k, count(*) from deals, jsonb_object_keys(properties) k group by k`);
  await ok(`select 1 union all select 2`);
  await ok(`table accounts`);
  await ok(`values (1), (2)`);
});

test('the statement handed on is the parsed one, without the trailing semicolon', async () => {
  assert.equal(await ok('select 1 from deals;'), 'select 1 from deals');
  assert.equal(await ok('  select name from accounts  ; -- done\n'), 'select name from accounts');
  assert.equal(await ok('select \'Ærø\' as name ;'), "select 'Ærø' as name");
});

test('anything but one SELECT is refused', async () => {
  await no('', /Write a SELECT/);
  await no('   ', /Write a SELECT/);
  await no('-- only a comment', /Write a SELECT/);
  await no('select 1; select 2', /one statement/);
  await no('select 1; delete from deals', /one statement/);
  await no('delete from deals', /Only a SELECT/);
  await no('update deals set amount = 0', /Only a SELECT/);
  await no('insert into deals values (1)', /Only a SELECT/);
  await no('drop table deals', /Only a SELECT/);
  await no('set role service_role', /Only a SELECT/);
  await no('reset role', /Only a SELECT/);
  await no('copy deals to stdout', /Only a SELECT/);
  await no('explain select 1', /Only a SELECT/);
  await no('begin', /Only a SELECT/);
  await no('selec 1', /does not parse/);
  await no(42);
});

test('comments and semicolon tricks do not hide a second statement', async () => {
  await no('select 1 /* ; */ ; delete from deals', /one statement/);
  await no('select 1 -- harmless\n; drop table deals', /one statement/);
  await no("select ';' ; select 2", /one statement/);
  await no('select $$;$$; select 2', /one statement/);
  await no('select 1 from deals) q; delete from x; select (1', /does not parse/);
  await no('select 1 /* unterminated', /does not parse/);
  // The parsed text is what runs: a comment that hid a statement in the raw text is gone from it.
  assert.equal(await ok('select 1 /* ; drop table deals */'), 'select 1 /* ; drop table deals */');
});

test('writes hidden inside a SELECT are refused', async () => {
  await no('with x as (delete from deals returning *) select * from x', /must be a SELECT/);
  await no('with x as (update deals set amount = 1 returning *) select 1', /must be a SELECT/);
  await no('with x as (insert into deals values (1) returning *) select 1', /must be a SELECT/);
  await no('select * into copy_of_deals from deals', /SELECT INTO/);
  await no('select * from deals for update', /Row locks/);
  await no('select * from deals for share', /Row locks/);
  await no('select 1 union (select 1 from deals for update)', /Row locks|not allow/);
  await no('select * from (select * from deals for no key update) q', /Row locks/);
});

test('only the views are readable, however the name is spelled', async () => {
  await no('select * from users', /"users" is not one of the views/);
  await no('select * from public.users', /"public.users" is not one of them/);
  await no('select * from "public"."users"', /public/);
  await no('select * from U&"\\0070ublic".users', /public/);
  await no('select * from U&"\\0075sers"', /"users"/);
  await no('select * from crm_raw_records', /not one of the views/);
  await no('select * from public.crm_raw_records', /public/);
  await no('select * from crm_raw_property_history', /not one of the views/);
  await no('select * from sql_scopes', /not one of the views/);
  await no('select * from model_deals', /not one of the views/);
  await no('select * from pg_class', /not one of the views/);
  await no('select * from pg_catalog.pg_class', /pg_catalog/);
  await no('select * from information_schema.tables', /information_schema/);
  await no('select * from pg_settings', /not one of the views/);
  await no('select * from pg_stat_activity', /not one of the views/);
  await no('select * from postgres.public.users', /database name/);
  await no('select * from root_sql.sql_scopes', /not one of the views/);
  await no('select * from "Accounts"', /"Accounts"/);
  await no('select * from "accounts "', /not one of the views/);
});

test('a relation reached through a subquery, a join or a set operation is checked too', async () => {
  await no('select * from deals where crm_id in (select external_id from crm_raw_records)', /crm_raw_records/);
  await no('select * from deals d join lateral (select * from public.workspaces) w on true', /public/);
  await no('select (select count(*) from pg_catalog.pg_roles) from deals', /pg_catalog/);
  await no('select * from deals where exists (select 1 from (select 1 from (select * from users) a) b)', /users/);
  await no('select 1 from deals union select 1 from users', /users/);
  await no('select array(select rolname from pg_authid)', /pg_authid/);
  await no('select * from deals, rows from (generate_series(1,2)) g, (table users) u', /users/);
  await no('select * from deals tablesample system (10)', /TABLESAMPLE/);
});

test('a WITH query can name nothing on the list, and is visible only where Postgres sees it', async () => {
  await no('with accounts as (select * from users) select * from accounts', /cannot be named "accounts"/);
  await no('with deals as (select 1) select * from deals', /cannot be named "deals"/);
  // a WITH name does not leak out of the subquery that defines it
  await no('select * from (with users as (select 1) select * from users) q, users', /"users"/);
  // a later WITH query sees an earlier one, not itself
  await no('with a as (select * from a) select * from a', /"a"/);
  await no('with recursive r as (select 1 union all select 1 from r) select * from r', /RECURSIVE/);
  // the other arm of a UNION does not see a WITH defined inside one arm
  await no('(with u as (select 1) select * from u) union all select * from u', /"u"/);
  // shadowing a catalog name with a WITH query is fine: it reads the WITH query
  await ok('with pg_class as (select 1 as x) select * from pg_class');
});

test('only plain built-in functions', async () => {
  for (const f of ['pg_sleep(1)', "set_config('role', 'service_role', false)", "current_setting('request.headers')",
    "dblink('host=x', 'select 1')", 'lo_import(\'/etc/passwd\')', 'lo_get(1)', "pg_read_file('/etc/passwd')",
    "pg_read_binary_file('x')", 'pg_ls_dir(\'.\')', 'pg_advisory_lock(1)', 'txid_current()', 'pg_backend_pid()',
    'pg_terminate_backend(1)', 'version()', "query_to_xml('select 1', true, true, '')", 'nextval(\'s\')',
    "pg_notify('c', 'x')", 'inet_server_addr()', "has_table_privilege('users', 'select')", 'random()',
    "format('%s', 1)", "regexp_replace('a', 'a', 'b')", 'workspace()', 'run_readonly_sql(null, null)']) {
    await no(`select ${f}`, /not allowed/);
  }
  await no('select public.lower(name) from people', /public\.lower/);
  await no('select root_sql.workspace()', /root_sql\.workspace/);
  await no('select "Lower"(name) from people', /Lower/);
  await no('select * from pg_sleep(1)', /pg_sleep/);
  await no('select * from deals, lateral pg_catalog.pg_sleep(10)', /pg_sleep/);
  await no("select * from json_to_record('{}') as x(a int)", /not allowed/);
  await no('select concat(variadic array[1,2])', /VARIADIC/);
  await ok('select pg_catalog.lower(name) from people');
  await ok('select count(*), max(amount), string_agg(name, \', \' order by name) from deals');
});

// GET-1650: functions people reach for in everyday reporting, and refusals that say what to do.
test('everyday reporting functions pass', async () => {
  await ok(`select to_date(properties->>'renewal_date', 'YYYY-MM-DD'), to_timestamp(1764547200), to_number('1,234.56', '9G999D99') from deals`);
  await ok(`select lpad(crm_id, 8, '0'), rpad(name, 20) from accounts`);
  await ok(`select array_length(array_agg(name), 1), cardinality(array_agg(name)), array_to_string(array_agg(name order by name), ', ') from accounts`);
  await ok(`select date_bin('7 days', close_date, timestamptz '2026-01-05'), count(*) from deals group by 1`);
  await ok(`select date_trunc('month', close_date, 'Asia/Tokyo') as month, sum(amount) from deals group by 1`);
  await ok(`select name from accounts where name similar to '%(GmbH|AG)%'`);
});

test('refusals say what to do', async () => {
  // A built-in that is not on the list is not called "not a plain built-in".
  const r = await no('select pg_sleep(1)', /not allowed/);
  assert.doesNotMatch(r, /only plain built-in functions are/);
  assert.match(r, /aggregates, window functions/);
  // A quoted name in the wrong case: the fix is the lowercase name.
  assert.match(await no('select * from "Deals"'), /exact case.*deals/);
  assert.match(await no('select * from root_sql."Accounts"'), /exact case.*accounts/);
});

test('session values, casts to catalog types, system columns and operators from other schemas', async () => {
  await no('select current_user', /date and time/);
  await no('select session_user', /date and time/);
  await no('select current_schema', /date and time/);
  await no("select 'public.users'::regclass", /regclass/);
  await no("select 'pg_sleep'::regproc", /regproc/);
  await no('select 1::oid', /oid/);
  await no('select x::public.my_type from deals', /public\.my_type/);
  await no('select ctid from deals', /ctid/);
  await no('select d.xmin from deals d', /xmin/);
  await no('select d.tableoid from deals d', /tableoid/);
  await no('select 1 operator(public.+) 1', /operator from another schema/);
  await ok('select 1 operator(pg_catalog.+) 1');
  await no('select * from deals where amount operator(public.=) any (select 1)', /operator from another schema/);
  await no('select * from deals order by amount using operator(public.<)', /operator from another schema/);
  await ok('select * from deals where amount = any (select 1) order by amount using <');
  await no('select public.users.id from deals', /"public" is another schema/);
  await ok('select root_sql.deals.name from root_sql.deals');
  await no('select $1', /Parameters/);
  await no("select xmlelement(name x)", /not allow/);
  await no("select * from deals where properties is json", /not allow/);
  await no('select name collate public.evil from deals', /collation/);
});
