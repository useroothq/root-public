-- GET-1615: the warehouse's model layer. Typed, stable tables to query, built on the raw layer
-- (2026_11_27_crm_warehouse_raw.sql) and the graph: model_accounts, model_people, model_deals,
-- model_activities, model_deal_stage_history. This is the contract SQL access (GET-1616), saved queries
-- and agents code against, so the raw layer and the substrate can change underneath without breaking it.
--
-- Each row carries the Northstar entity it resolved to (entity_id, merged records followed to the one
-- that survived), so one person or company is one row of the graph even when the CRM has duplicates.
-- Activities carry no bodies: the text of an email or a call stays behind the message privacy rules.
--
-- Views, security_invoker on, so every read goes through the underlying tables' row level security.
-- Needs the raw layer first. Safe to re-run (create or replace).

-- A provider's text as a time, or null when it is not one (HubSpot sends ISO strings and, for some
-- properties, epoch milliseconds).
create or replace function public.crm_raw_ts(v text) returns timestamptz
language plpgsql stable as $$  -- stable, not immutable: a text time reads in the session's time zone
begin
  if v is null or btrim(v) = '' then return null; end if;
  if v ~ '^\d{10,13}$' then return to_timestamp(v::numeric / case when length(v) = 13 then 1000 else 1 end); end if;
  return v::timestamptz;
exception when others then return null;
end $$;

-- A provider's text as a number, or null when it is not one.
create or replace function public.crm_raw_num(v text) returns numeric
language plpgsql immutable as $$
begin
  if v is null or btrim(v) = '' then return null; end if;
  return replace(v, ',', '')::numeric;
exception when others then return null;
end $$;

-- The Northstar entity an identifier resolves to, a merged entity followed to the one it merged into.
create or replace function public.crm_raw_entity(ws uuid, id_kind text, id_value text) returns uuid
language sql stable as $$
  select coalesce(e.merged_into, e.id)
  from public.entity_identifiers i
  join public.entities e on e.id = i.entity_id
  where i.workspace_id = ws and i.kind = id_kind and i.value = lower(id_value) and i.status = 'active'
  order by i.last_seen_at desc
  limit 1
$$;

create or replace view public.model_accounts with (security_invoker = on) as
select
  r.workspace_id, r.provider, r.external_id as crm_id,
  public.crm_raw_entity(r.workspace_id, 'hubspot_company', r.external_id) as entity_id,
  r.properties->>'name'            as name,
  lower(nullif(r.properties->>'domain', '')) as domain,
  r.properties->>'industry'        as industry,
  r.properties->>'city'            as city,
  r.properties->>'country'         as country,
  r.properties->>'phone'           as phone,
  r.properties->>'lifecyclestage'  as lifecycle_stage,
  r.properties->>'hubspot_owner_id' as owner_id,
  r.source_created_at as created_at,
  r.source_updated_at as updated_at,
  r.archived,
  r.properties,
  r.fetched_at as synced_at
from public.crm_raw_records r
where r.object_type = 'companies';

create or replace view public.model_people with (security_invoker = on) as
select
  r.workspace_id, r.provider, r.external_id as crm_id,
  public.crm_raw_entity(r.workspace_id, 'hubspot', r.external_id) as entity_id,
  lower(nullif(r.properties->>'email', '')) as email,
  r.properties->>'firstname'       as first_name,
  r.properties->>'lastname'        as last_name,
  nullif(btrim(concat_ws(' ', r.properties->>'firstname', r.properties->>'lastname')), '') as name,
  r.properties->>'jobtitle'        as job_title,
  r.properties->>'company'         as company_name,
  r.properties->>'phone'           as phone,
  r.properties->>'lifecyclestage'  as lifecycle_stage,
  r.properties->>'hs_lead_status'  as lead_status,
  r.properties->>'hubspot_owner_id' as owner_id,
  r.source_created_at as created_at,
  r.source_updated_at as updated_at,
  r.archived,
  r.properties,
  r.fetched_at as synced_at
from public.crm_raw_records r
where r.object_type = 'contacts';

create or replace view public.model_deals with (security_invoker = on) as
select
  r.workspace_id, r.provider, r.external_id as crm_id,
  d.entity_id,
  r.properties->>'dealname'        as name,
  public.crm_raw_num(r.properties->>'amount') as amount,
  r.properties->>'deal_currency_code' as currency,
  r.properties->>'pipeline'        as pipeline_id,
  r.properties->>'dealstage'       as stage_id,
  st.label                         as stage_label,
  st.canonical                     as stage,
  public.crm_raw_ts(r.properties->>'closedate')  as close_date,
  public.crm_raw_ts(r.properties->>'createdate') as opened_at,
  coalesce(nullif(r.properties->>'closed_lost_reason', ''), nullif(r.properties->>'lost_reason', '')) as lost_reason,
  nullif(r.properties->>'closed_won_reason', '') as won_reason,
  r.properties->>'hubspot_owner_id' as owner_id,
  acc.account_entity_id,
  r.source_created_at as created_at,
  r.source_updated_at as updated_at,
  r.archived,
  r.properties,
  r.fetched_at as synced_at
from public.crm_raw_records r
cross join lateral (select public.crm_raw_entity(r.workspace_id, 'deal_hubspot', r.external_id) as entity_id) d
left join lateral (
  select s.label, s.canonical from public.workspace_stages s
  where s.workspace_id = r.workspace_id and s.external_ref = r.properties->>'dealstage'
    and (s.pipeline_ref is null or s.pipeline_ref = r.properties->>'pipeline')
  order by (s.pipeline_ref is not null) desc
  limit 1
) st on true
left join lateral (
  select rel.to_entity_id as account_entity_id from public.relationships rel
  where rel.workspace_id = r.workspace_id and rel.type = 'belongs_to' and rel.from_entity_id = d.entity_id
  order by rel.computed_at desc
  limit 1
) acc on true
where r.object_type = 'deals';

-- Calls, emails, meetings and notes: when, what kind, the title and the outcome. No bodies.
create or replace view public.model_activities with (security_invoker = on) as
select
  r.workspace_id, r.provider, r.external_id as crm_id,
  case r.object_type when 'calls' then 'call' when 'emails' then 'email' when 'meetings' then 'meeting' when 'notes' then 'note' end as type,
  coalesce(public.crm_raw_ts(r.properties->>'hs_meeting_start_time'), public.crm_raw_ts(r.properties->>'hs_timestamp')) as occurred_at,
  public.crm_raw_ts(r.properties->>'hs_meeting_end_time') as ended_at,
  coalesce(r.properties->>'hs_call_title', r.properties->>'hs_email_subject', r.properties->>'hs_meeting_title') as title,
  coalesce(r.properties->>'hs_call_direction', r.properties->>'hs_email_direction') as direction,
  coalesce(r.properties->>'hs_call_status', r.properties->>'hs_email_status', r.properties->>'hs_meeting_outcome') as status,
  public.crm_raw_num(r.properties->>'hs_call_duration') as duration_ms,
  r.properties->>'hubspot_owner_id' as owner_id,
  r.source_created_at as created_at,
  r.source_updated_at as updated_at,
  r.archived,
  r.fetched_at as synced_at
from public.crm_raw_records r
where r.object_type in ('calls', 'emails', 'meetings', 'notes');

-- Every deal stage change, oldest to newest per deal: the raw material of cycle length and slippage.
create or replace view public.model_deal_stage_history with (security_invoker = on) as
select
  h.workspace_id, h.provider, h.external_id as deal_crm_id,
  public.crm_raw_entity(h.workspace_id, 'deal_hubspot', h.external_id) as deal_entity_id,
  h.value as stage_id,
  st.label as stage_label,
  st.canonical as stage,
  h.changed_at,
  h.source_type
from public.crm_raw_property_history h
left join lateral (
  select s.label, s.canonical from public.workspace_stages s
  where s.workspace_id = h.workspace_id and s.external_ref = h.value
  limit 1
) st on true
where h.object_type = 'deals' and h.property = 'dealstage';

-- Only the service role reads these today; SQL access (GET-1616) adds its own read-only path.
revoke all on public.model_accounts, public.model_people, public.model_deals, public.model_activities, public.model_deal_stage_history from anon, authenticated;
grant select on public.model_accounts, public.model_people, public.model_deals, public.model_activities, public.model_deal_stage_history to service_role;
revoke all on function public.crm_raw_ts(text), public.crm_raw_num(text), public.crm_raw_entity(uuid, text, text) from public, anon, authenticated;
grant execute on function public.crm_raw_ts(text), public.crm_raw_num(text), public.crm_raw_entity(uuid, text, text) to service_role;
