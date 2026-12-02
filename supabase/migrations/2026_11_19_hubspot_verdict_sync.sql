-- HubSpot sync: the CRM's verdicts, not its log (2026-11-17). Additive and idempotent.
--
-- 1. sync_engagements   HubSpot's own calls, emails, meetings, notes and AI summaries are read only
--                       when a workspace turns this on. Default off. Nothing already synced changes.
-- 2. deals_synced_at    the hourly deal sync's own cursor, beside last_synced_at (twice a day).
-- 3. write-back off     push_activities and create_in_crm default to false. The push handler is
--                       commented out in both processes; these defaults were the only other thing
--                       between one uncommented line and Northstar writing into a customer's CRM.
--                       Existing rows are set false too: no column records who turned them on, and
--                       the settings routes wrote the default back on every save, so an explicit
--                       "on" cannot be told from the old default. With the push handler off, false
--                       changes nothing anyone has today; a team that wants it turns it on again.
--                       (On the infra database crm_sync_configs held 0 rows on 2026-11-17.)
-- 4. crm_personal_contact_ids
--                       people whose record is visible only because a CRM holds them and whose every
--                       address is free mail. Their CRM fields are the team's; the app keeps their
--                       conversations closed to the Message content setting (messagePrivacy.mjs).

-- ── 1 + 2 ───────────────────────────────────────────────────────────────────
ALTER TABLE public.crm_sync_configs
  ADD COLUMN IF NOT EXISTS sync_engagements boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS deals_synced_at  timestamptz;

COMMENT ON COLUMN public.crm_sync_configs.sync_engagements IS
  'HubSpot only: also read calls, emails, meetings, notes, AI summaries, recaps and transcripts. Off by default (2026-11-17).';
COMMENT ON COLUMN public.crm_sync_configs.deals_synced_at IS
  'Cursor of the hourly HubSpot deal sync (deals and in-scope companies). last_synced_at is the twice-daily one.';

-- ── 3 ───────────────────────────────────────────────────────────────────────
ALTER TABLE public.crm_sync_configs ALTER COLUMN push_activities SET DEFAULT false;
ALTER TABLE public.crm_sync_configs ALTER COLUMN create_in_crm SET DEFAULT false;
UPDATE public.crm_sync_configs
   SET push_activities = false, create_in_crm = false
 WHERE push_activities IS DISTINCT FROM false OR create_in_crm IS DISTINCT FROM false;

-- ── 4 ───────────────────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION public.crm_personal_contact_ids(p_workspace uuid)
RETURNS TABLE (entity_id uuid)
LANGUAGE sql STABLE
SET search_path = public
AS $$
  WITH crm_people AS (
    SELECT DISTINCT i.entity_id
    FROM entity_identifiers i
    JOIN entities e ON e.id = i.entity_id AND e.type = 'person'
    WHERE i.workspace_id = p_workspace
      AND i.kind IN ('hubspot', 'salesforce', 'pipedrive', 'attio', 'crm')
      AND coalesce(i.status, 'active') = 'active'
  ),
  addresses AS (
    SELECT i.entity_id, lower(split_part(i.value, '@', 2)) AS domain
    FROM entity_identifiers i
    JOIN crm_people c ON c.entity_id = i.entity_id
    WHERE i.workspace_id = p_workspace AND i.kind = 'email' AND i.value LIKE '%@%'
      AND coalesce(i.status, 'active') = 'active'
  ),
  free_only AS (
    SELECT a.entity_id FROM addresses a
    GROUP BY a.entity_id
    HAVING bool_and(public.is_free_email_domain(a.domain))
  )
  SELECT f.entity_id FROM free_only f
  -- Shared by hand, or by the GET-1346 rules (a business relationship, a conversation with a shared
  -- work contact, an owner who shares personal addresses): those open like any company record.
  WHERE NOT EXISTS (SELECT 1 FROM public.shared_entity_ids(p_workspace) s WHERE s.entity_id = f.entity_id);
$$;

REVOKE ALL ON FUNCTION public.crm_personal_contact_ids(uuid) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.crm_personal_contact_ids(uuid) TO service_role;
