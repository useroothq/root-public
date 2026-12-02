-- Raw with no owner is still somebody's conversation (visibility audit G14, 2026-11-17).
--
-- 1. A message row with no owner (a sequencer's or a CRM's log of a rep's email, a HubSpot email by a
--    rep who holds no seat) opened to everyone. It now opens like any other message: its participants,
--    the members whose mailbox holds a copy, or everyone when the workspace opened message content.
-- 2. The admin branch in the final WHERE is gone. The app always passed p_viewer_is_admin = false
--    (observations.ts): admins read their own raw, never a teammate's (GET-1143). The parameter stays
--    in the signature so existing callers keep working; it is ignored.
--
-- Same function as 2026_11_14_whatsapp_message_privacy.sql otherwise. Mirrors canReadMessage in
-- packages/core/src/privacy/messagePrivacy.mjs. Idempotent.

create or replace function public.visible_observations_v2(
  p_workspace_id uuid,
  p_entity_id uuid,
  p_viewer_user_id uuid,
  p_viewer_emails text[],
  p_viewer_is_admin boolean,
  p_property text default null,
  p_kind text default null,
  p_as_of timestamptz default null,
  p_limit int default 200,
  p_content_open boolean default false
)
returns table (
  id uuid,
  entity_id uuid,
  kind text,
  property text,
  value jsonb,
  source text,
  method text,
  source_confidence double precision,
  observed_at timestamptz,
  ingested_at timestamptz,
  owner_user_id uuid,
  external_id text,
  source_ref text,
  redacted boolean
)
language sql
stable
security definer
set search_path = public
as $$
  with scoped as (
    select o.*,
           (o.property in (
              'interaction.email_sent', 'interaction.email_received', 'interaction.email_reply', 'interaction.email_replied',
              'interaction.linkedin_message', 'interaction.linkedin_message_sent', 'interaction.linkedin_message_received',
              'interaction.linkedin_replied', 'interaction.linkedin_reply',
              'interaction.linkedin_inmail', 'interaction.linkedin_inmail_sent', 'interaction.linkedin_inmail_received',
              'interaction.slack_dm', 'evidence.slack_dm_conversation',
              'interaction.whatsapp_message'
            )) as is_message
    from public.observations o
    where o.workspace_id = p_workspace_id
      and o.entity_id = p_entity_id
      and (p_property is null or o.property = p_property)
      and (p_kind is null or o.kind = p_kind)
      and (p_as_of is null or o.observed_at <= p_as_of)
  ),
  judged as (
    select s.*,
           -- coalesce: any NULL in the chain (a legacy row without cc) must read as "not on it",
           -- never as an unknown that leaves `redacted` null.
           coalesce(not s.is_message
             or p_viewer_user_id is null
             or p_content_open
             or s.owner_user_id = p_viewer_user_id
             or coalesce(s.raw -> 'mailbox_owner_ids', '[]'::jsonb) ? p_viewer_user_id::text
             or lower(coalesce(s.raw #>> '{participants,from}', s.raw ->> 'from', '')) = any(coalesce(p_viewer_emails, '{}'))
             or coalesce(s.raw #> '{participants,to}', '[]'::jsonb) ?| coalesce(p_viewer_emails, '{}')
             or coalesce(s.raw #> '{participants,cc}', '[]'::jsonb) ?| coalesce(p_viewer_emails, '{}')
             or (jsonb_typeof(s.raw -> 'to') = 'array' and (s.raw -> 'to') ?| coalesce(p_viewer_emails, '{}'))
             or (jsonb_typeof(s.raw -> 'cc') = 'array' and (s.raw -> 'cc') ?| coalesce(p_viewer_emails, '{}')),
           false) as content_ok
    from scoped s
  )
  select j.id, j.entity_id, j.kind, j.property,
         case when j.content_ok then j.value
              else jsonb_build_object(
                'description',
                case when j.property like 'interaction.email_%'
                     then 'Email ' || case when j.property like '%_sent' or (j.raw ->> 'is_outbound') = 'true' then 'sent' else 'received' end
                     when j.property in ('interaction.slack_dm', 'evidence.slack_dm_conversation')
                     then 'Slack message ' || case when (j.raw ->> 'is_outbound') = 'true' then 'sent' else 'received' end
                     when j.property = 'interaction.whatsapp_message'
                     then 'WhatsApp message ' || case when (j.raw ->> 'is_outbound') = 'true' then 'sent' else 'received' end
                     else 'LinkedIn message ' || case when j.property like '%_sent' or (j.raw ->> 'is_outbound') = 'true' then 'sent' else 'received' end
                end,
                'summary', null)
         end as value,
         j.source, j.method, j.source_confidence, j.observed_at, j.ingested_at, j.owner_user_id,
         j.external_id, j.source_ref,
         not j.content_ok as redacted
  from judged j
  -- Which rows are returned at all: messages always (their content is judged above); anything else
  -- when nobody owns it or it is the viewer's own. No admin branch (G14): p_viewer_is_admin is ignored.
  where j.is_message or j.owner_user_id is null or j.owner_user_id = p_viewer_user_id
  order by j.observed_at desc
  limit least(coalesce(p_limit, 200), 5000);
$$;

comment on function public.visible_observations_v2(uuid, uuid, uuid, text[], boolean, text, text, timestamptz, int, boolean) is
  'Observations for one entity as a named viewer may see them. Message content (email / LinkedIn / Slack DM / WhatsApp) is readable only by its participants and the members whose account holds a copy (a row with no owner too, 2026-11-17), or by every caller when p_content_open (the workspace opened message content on a company record, GET-1254); everyone else gets the row with a label and redacted = true. p_viewer_is_admin is ignored: no admin reads a teammate''s raw. Mirrors packages/core/src/privacy/messagePrivacy.mjs.';

grant execute on function public.visible_observations_v2(uuid, uuid, uuid, text[], boolean, text, text, timestamptz, int, boolean) to service_role;
