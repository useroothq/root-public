# The data model

Root keeps your CRM in Postgres you own, in two layers: what the CRM sent (raw), and typed tables to query (model). The HubSpot sync writes both on every run. Nothing here is edited by hand: deals are born in the CRM, and Root mirrors them.

HubSpot is the first source. The raw layer holds the records the sync's scope reads: open deals and deals closed in the last 24 months, the companies on them plus customers, and the people on those deals.

## Model tables (query these)

| Table | One row per | Columns |
|---|---|---|
| `model_accounts` | company in the CRM | `crm_id`, `entity_id`, `name`, `domain`, `industry`, `city`, `country`, `phone`, `lifecycle_stage`, `owner_id`, `created_at`, `updated_at`, `archived`, `properties`, `synced_at` |
| `model_people` | contact in the CRM | `crm_id`, `entity_id`, `email`, `first_name`, `last_name`, `name`, `job_title`, `company_name`, `phone`, `lifecycle_stage`, `lead_status`, `owner_id`, `created_at`, `updated_at`, `archived`, `properties`, `synced_at` |
| `model_deals` | deal in the CRM | `crm_id`, `entity_id`, `name`, `amount`, `currency`, `pipeline_id`, `stage_id`, `stage_label`, `stage`, `close_date`, `opened_at`, `lost_reason`, `won_reason`, `owner_id`, `account_entity_id`, `created_at`, `updated_at`, `archived`, `properties`, `synced_at` |
| `model_activities` | call, email, meeting or note | `crm_id`, `type`, `occurred_at`, `ended_at`, `title`, `direction`, `status`, `duration_ms`, `owner_id`, `created_at`, `updated_at`, `archived`, `synced_at` |
| `model_deal_stage_history` | deal stage change | `deal_crm_id`, `deal_entity_id`, `stage_id`, `stage_label`, `stage`, `changed_at`, `source_type` |

Every table also has `workspace_id` and `provider`.

- `entity_id` is the Root record the CRM row resolved to. Two CRM duplicates of one person resolve to the same `entity_id`, and a merged record points at the one it merged into. Join on it to reach the graph: claims, scores, relationships.
- `stage` is Root's canonical stage (`discovery`, `negotiation`, `closed_won`, ...), and `stage_label` is the CRM's own name for it.
- `properties` is the full record as the CRM sent it, for any field the typed columns leave out.
- `model_activities` carries no bodies. The text of an email or a call stays behind the message privacy rules.

## Raw tables (what the CRM sent)

| Table | What it holds |
|---|---|
| `crm_raw_records` | The latest version of each record: `object_type`, `external_id`, `properties` (JSONB), `source_created_at`, `source_updated_at`, `archived`, `payload_hash`, `first_seen_at`, `fetched_at`. |
| `crm_raw_property_history` | Each change to a tracked property (deal stage, amount and close date; contact lifecycle and lead status): `property`, `value`, `changed_at`, `source_type`, `source_id`. |
| `crm_sync_runs` | One row per sync: `trigger`, `tier`, `since`, `status` (`running`, `success`, `partial`, `failed`), `started_at`, `finished_at`, `counts`, `errors`, `warnings`, `truncated`, `raw_records`. |

## Read it with SQL

You, your agent or your BI tool can run read-only SQL over your own workspace's warehouse. It reads six views in the schema `root_sql`, and nothing else:

| View | From | Columns |
|---|---|---|
| `accounts` | `model_accounts` | as above, without `workspace_id` and `provider` |
| `people` | `model_people` | as above, without `workspace_id` and `provider` |
| `deals` | `model_deals` | as above, without `workspace_id` and `provider` |
| `activities` | `model_activities` | as above, without `workspace_id` and `provider`; `title` is empty for emails (a subject is message content) |
| `deal_stage_history` | `model_deal_stage_history` | as above, without `workspace_id` and `provider` |
| `sync_runs` | `crm_sync_runs` | `id`, `trigger`, `tier`, `since`, `status`, `started_at`, `finished_at`, `counts`, `warnings`, `truncated`, `raw_records`, `error_count` (the error text stays out) |

The raw tables are not readable this way: raw engagement rows hold email and call bodies, which stay behind the message privacy rules.

Three ways in:

- **API:** `POST /v2/sql` with `{ "query": "select ...", "limit": 1000 }` (`limit` up to 5,000). It answers `{ columns, rows, row_count, truncated, ms }`. A query that is refused comes back as a 400 that says why.
- **MCP:** the `sql` tool, a client of the same endpoint.
- **Self-host:** a read-only database login, below.

Who sees what: exactly what the caller sees everywhere else in Root (Settings › Permissions). An owner, an admin and a workspace key read the whole workspace; so does every member of an open workspace. A member of a closed workspace, or an API key acting as one, reads their own book: the accounts and people they are in touch with and the deals on those accounts. Nobody reads someone else's personal records. Rows with no account on them (`activities`, `sync_runs`) and CRM rows that resolved to no Root record are read only by someone who reads the whole workspace. The API works the book out with the same rule its other reads use and hands it to the database, which holds the query to it (`supabase/migrations/2026_11_28_sql_access_per_person.sql`). Any key that may read can run SQL, read-only keys included.

What a query may be: one `SELECT` (a `WITH` query is fine if it only reads), over the six views, calling plain built-in functions: aggregates (`count`, `sum`, `avg`, `min`, `max`, `string_agg`, ...), window functions, text (`lower`, `trim`, `substring`, `lpad`, ...), dates (`date_trunc`, `date_bin`, `extract`, `age`, `now()`, `to_char`, `to_date`, `to_timestamp`), numbers (`round`, `floor`, `abs`, `to_number`, ...), arrays (`array_length`, `array_to_string`) and JSON (`->`, `->>`, `jsonb_build_object`, `jsonb_array_elements`, ...). View and column names are case-insensitive unless quoted: `Deals` and `deals` are the same view, `"Deals"` is not one. Anything else is refused before it reaches the database. The database holds the same line on its own: the query runs as a role that can read only the six views, only your workspace's rows in them, and everything it did is rolled back when it ends (`supabase/migrations/2026_11_28_sql_access.sql` lists each guarantee). Each query is recorded in the op log with its hash and length, never its text or its rows.

## What to know before you add things up

- **Times are UTC.** Every time column is a `timestamptz` and a query runs in UTC. A moment (an activity's `occurred_at`) can be grouped in your own zone: `date_trunc('month', occurred_at, 'Europe/Berlin')`. A date with no time, like a close date picked in HubSpot, arrives as midnight UTC: group it in UTC (`date_trunc('month', close_date)`), because a zone west of UTC moves it to the day before.
- **What becomes a time:** ISO 8601 (`2026-11-01`, `2026-11-01T10:00:00Z`, `2026-11-01T10:00:00+09:00`; no zone means UTC) and epoch seconds or milliseconds. Anything else is null: `01/11/2026` is not guessed (1 November or 11 January?), and words like `now` are not times.
- **What becomes a number:** plain numbers (`24000`, `24000.50`, `-500`, `1e5`) and thousands commas in their places (`1,234.56`). Anything else is null rather than a guess: `24,5` and `24.000,50` (decimal commas) are null, not 245 and 24.0005. `NaN` and `Infinity` are null too, so one odd value cannot turn a sum into `NaN`.
- **Currencies.** `amount` is in each deal's own `currency`, so a sum across currencies adds unlike things. Group by `currency`, or add up HubSpot's amount in the company currency, which the sync keeps: `sum(nullif(properties->>'amount_in_home_currency', '')::numeric)`.
- **Archived records are included**, flagged by `archived`. Add `where not archived` to count what is live in the CRM.
- **The result:** `columns` always names every column, even when there are no rows. A number past 2^53 (9,007,199,254,740,991), which a JSON client would round, comes back as a string so no digit is lost; numbers nested inside a JSON value are left as they are.

## Examples

Open pipeline by stage:

```sql
select stage_label, count(*) as deals, sum(amount) as value
from deals
where stage not in ('closed_won', 'closed_lost') and not archived
group by stage_label
order by value desc nulls last;
```

Days each won deal took, from open to close:

```sql
select name, amount, close_date::date - opened_at::date as days_to_close
from deals
where stage = 'closed_won'
order by close_date desc;
```

Won revenue by month, per currency:

```sql
select date_trunc('month', close_date) as month, currency, sum(amount) as won
from deals
where stage = 'closed_won' and not archived
group by 1, 2
order by 1, 2;
```

When the last sync ran and how it ended:

```sql
select trigger, status, started_at, finished_at, raw_records, error_count
from sync_runs
order by started_at desc
limit 5;
```

Inside the app's own database code the same tables are `model_deals`, `crm_sync_runs` and so on, in `public`.

## A read-only connection on self-host

A self-hosted instance can hand Metabase, Redash or psql a login of its own. Run this once as the database owner (in the bundled stack: `docker compose exec db psql -U postgres`), with a long password of your choosing:

```sql
create role root_sql_login login password 'choose-a-long-password'
  nosuperuser nocreatedb nocreaterole nobypassrls inherit;
grant root_sql_reader to root_sql_login;
alter role root_sql_login set search_path = root_sql;
alter role root_sql_login set default_transaction_read_only = on;
alter role root_sql_login set statement_timeout = '30s';
```

Then connect with user `root_sql_login` to database `postgres` and query `accounts`, `deals` and the rest. The login has the reader role's grants and nothing more: it reads the six views and cannot read the raw tables, any other table, or become another role.

A direct connection has no request to say which workspace it reads or whose book, so it reads the instance's whole workspace (personal records included: it is the operator's login) when the instance has exactly one, which is the usual self-host setup. With two or more it reads no rows at all. The bundled database is not published outside the compose network: run the BI tool in that network, or reach the database through an SSH tunnel. Root Cloud never hands out a database connection; use the API or the MCP tool there.

## In the app

The Data model page (`/data`, the sidebar's Build › Data model, open source and on every plan) is for working with the data: every table in one list, grouped Built-in (Companies, People, Deals), Yours (custom objects) and Synced (one per object type in `crm_raw_records`, "HubSpot deals", "HubSpot calls"), and `/data/<table>` opens its records. Built-in and custom tables open in the app's own records table. A synced table opens as a read-only grid of its rows: the property keys as columns, a search over the name-like properties, a sort by one column, 50 rows a page.

Settings › Data model is where the schema is configured: fields and relationships on every table, with the synced tables listed beside them, read-only.

Both read two endpoints, backed by `packages/core/src/db/syncedTables.ts`:

- `GET /api/data-model/synced`: the synced tables, with rows counted per object type on the primary key, the property keys of the newest 200 rows, and each provider's last finished sync from `crm_sync_runs`.
- `GET /api/data-model/synced/:provider/:objectType/rows`: one page of a table's rows. The sort key must be a key the rows carry, and JSON values sort as text.

Message bodies, notes and call or meeting summaries (`hs_call_body`, `hs_email_text`, `hs_email_html`, `hs_meeting_body`, `hs_internal_meeting_notes`, `hs_note_body`, `hs_ai_summary`, `hs_call_summary`, `hs_meeting_summary`, `hs_body_preview`) are never returned, the same as the model views. Without the warehouse tables both answer empty.

## Where this is going

Saved queries that a Play, an agent or a HubSpot card can call by name come next, and the Data model page in the app will run SQL through the same endpoint.
