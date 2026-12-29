-- A private mailbox overrides account-wide access. Owners, copy holders and participants keep access.
CREATE OR REPLACE FUNCTION public.visible_observations_v2(p_workspace_id uuid, p_entity_id uuid, p_viewer_user_id uuid, p_viewer_emails text[], p_viewer_is_admin boolean, p_property text DEFAULT NULL::text, p_kind text DEFAULT NULL::text, p_as_of timestamp with time zone DEFAULT NULL::timestamp with time zone, p_limit integer DEFAULT 200, p_content_open boolean DEFAULT false) RETURNS TABLE(id uuid, entity_id uuid, kind text, property text, value jsonb, source text, method text, source_confidence double precision, observed_at timestamp with time zone, ingested_at timestamp with time zone, owner_user_id uuid, external_id text, source_ref text, redacted boolean)
    LANGUAGE sql STABLE SECURITY DEFINER
    SET search_path TO 'public'
    AS $$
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
             or (p_content_open and (s.property not like 'interaction.email_%' or not exists (
               select 1 from public.workspace_members wm
               where wm.workspace_id = p_workspace_id and cardinality(wm.personal_mailboxes) > 0
                 and (
                   lower(coalesce(s.raw #>> '{participants,from}', s.raw->>'from', '')) = any(wm.personal_mailboxes)
                   or coalesce(s.raw #> '{participants,to}', s.raw->'to', '[]'::jsonb) ?| wm.personal_mailboxes
                   or coalesce(s.raw #> '{participants,cc}', s.raw->'cc', '[]'::jsonb) ?| wm.personal_mailboxes
                   or ((wm.user_id = s.owner_user_id or (s.raw->'mailbox_owner_ids') ? wm.user_id::text)
                     and (nullif(s.raw->>'source_mailbox','') is null
                       or lower(s.raw->>'source_mailbox') = any(wm.personal_mailboxes)))
                 )
             )))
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
