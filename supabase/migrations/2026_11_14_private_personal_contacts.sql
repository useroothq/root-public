-- Personal contacts stay private, work contacts are shared (GET-1346).
--
-- Until now every record that is not in the CRM and was never shared by hand was private to the
-- seats whose data brought it in (GET-1143), work contacts included. Now the address and the
-- relationship decide:
--
--   work domain (acme.com)        shared
--   free email (gmail, outlook)   only its owners, until one of these:
--                                   they are on a conversation with a shared work contact,
--                                   the relationship read says prospect, customer or partner,
--                                   one of their owners has Personal addresses set to Share
--   Friend or Network, any domain only its owners
--
-- Shared by hand (is_shared true) and the CRM still share anything. Undo share now writes
-- is_shared false, which keeps a record private even when the rules above would share it.
-- A company is shared once one of its people is. A deal still follows its account.
--
-- Personal addresses becomes private | share | skip. 'track' (file them like anyone) becomes
-- 'private': those people were private already, so nobody sees more than before.

-- ── Personal addresses ──────────────────────────────────────────────────────
ALTER TABLE public.workspace_members DROP CONSTRAINT IF EXISTS workspace_members_personal_addresses_check;
UPDATE public.workspace_members SET personal_addresses = 'private' WHERE personal_addresses = 'track';
ALTER TABLE public.workspace_members ADD CONSTRAINT workspace_members_personal_addresses_check
  CHECK (personal_addresses IS NULL OR personal_addresses IN ('private', 'share', 'skip'));

UPDATE public.workspaces SET personal_addresses = 'private' WHERE personal_addresses = 'track';
ALTER TABLE public.workspaces ALTER COLUMN personal_addresses SET DEFAULT 'private';
ALTER TABLE public.workspaces DROP CONSTRAINT IF EXISTS workspaces_personal_addresses_check;
ALTER TABLE public.workspaces ADD CONSTRAINT workspaces_personal_addresses_check
  CHECK (personal_addresses IN ('private', 'share', 'skip'));

-- ── Free email domains ──────────────────────────────────────────────────────
-- The same list as FREE_EMAIL_DOMAINS in packages/core/src/utils/identity.ts (a core test keeps them equal).
CREATE OR REPLACE FUNCTION public.is_free_email_domain(p_domain text)
RETURNS boolean
LANGUAGE sql IMMUTABLE
AS $$
  SELECT lower(regexp_replace(trim(coalesce(p_domain, '')), '^www\.', '')) = ANY (ARRAY[
    'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'hotmail.co.uk',
    'live.com', 'msn.com', 'yahoo.com', 'yahoo.co.uk', 'ymail.com', 'icloud.com',
    'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'gmx.com',
    'gmx.de', 'gmx.net', 'web.de', 'mail.com', 'zoho.com', 'pm.me', 'fastmail.com',
    'gmx.at', 'gmx.ch', 't-online.de', 'yahoo.de', 'hotmail.de', 'outlook.de', 'live.de', 'aol.de',
    'freenet.de', 'posteo.de', 'mailbox.org', 'hey.com', 'yandex.com', 'protonmail.ch'
  ]);
$$;

-- ── What is shared ──────────────────────────────────────────────────────────
-- Every person and company the team reads although nobody shared it by hand and no CRM holds it.
CREATE OR REPLACE FUNCTION public.auto_shared_entity_ids(p_workspace uuid)
RETURNS TABLE (entity_id uuid)
LANGUAGE sql STABLE
SET search_path = public
AS $$
  WITH own_domains AS (
    SELECT lower(domain) AS domain FROM workspace_own_domains WHERE workspace_id = p_workspace
  ),
  emails AS (
    SELECT i.entity_id, lower(split_part(i.value, '@', 2)) AS domain
    FROM entity_identifiers i
    JOIN entities e ON e.id = i.entity_id AND e.type = 'person'
    WHERE i.workspace_id = p_workspace AND i.kind = 'email' AND i.value LIKE '%@%'
  ),
  -- Who they are to us: the relationship read on the person, else a rule on their domain.
  person_group AS (
    SELECT cr.contact_id AS entity_id, cr.group_key
    FROM contact_relationships cr
    WHERE cr.workspace_id = p_workspace AND coalesce(cr.status, '') <> 'rejected'
  ),
  domain_group AS (
    SELECT DISTINCT em.entity_id, r.group_key
    FROM emails em
    JOIN relationship_domain_rules r ON r.workspace_id = p_workspace AND lower(r.domain) = em.domain
    WHERE coalesce(r.status, '') <> 'rejected'
  ),
  personal AS (
    SELECT entity_id FROM person_group WHERE group_key IN ('friend', 'network')
    UNION
    SELECT d.entity_id FROM domain_group d
    WHERE d.group_key IN ('friend', 'network')
      AND NOT EXISTS (SELECT 1 FROM person_group p WHERE p.entity_id = d.entity_id)
  ),
  business AS (
    SELECT entity_id FROM person_group WHERE group_key IN ('prospect', 'customer', 'partner')
  ),
  kept_private AS (
    SELECT c.entity_id FROM claims c
    WHERE c.workspace_id = p_workspace AND c.property = 'is_shared' AND c.invalid_at IS NULL AND c.value = 'false'::jsonb
  ),
  work_people AS (
    SELECT DISTINCT em.entity_id
    FROM emails em
    WHERE NOT public.is_free_email_domain(em.domain)
      AND NOT EXISTS (SELECT 1 FROM own_domains o WHERE o.domain = em.domain)
  ),
  free_people AS (
    SELECT DISTINCT em.entity_id FROM emails em
    WHERE public.is_free_email_domain(em.domain)
      AND NOT EXISTS (SELECT 1 FROM work_people w WHERE w.entity_id = em.entity_id)
  ),
  shared_work AS (
    SELECT w.entity_id FROM work_people w
    WHERE NOT EXISTS (SELECT 1 FROM personal p WHERE p.entity_id = w.entity_id)
  ),
  -- Someone on a conversation with a shared work contact is part of that business.
  with_work AS (
    SELECT DISTINCT (p->>'entity_id')::uuid AS entity_id
    FROM conversations c
    CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(c.participants) = 'array' THEN c.participants ELSE '[]'::jsonb END) p
    WHERE c.workspace_id = p_workspace
      AND p->>'entity_id' ~ '^[0-9a-fA-F-]{36}$'
      AND EXISTS (
        SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.participants) = 'array' THEN c.participants ELSE '[]'::jsonb END) q
        JOIN shared_work s ON q->>'entity_id' = s.entity_id::text
        WHERE q->>'entity_id' <> p->>'entity_id'
      )
  ),
  -- An owner who chose Share for their personal addresses.
  owner_shares AS (
    SELECT DISTINCT c.entity_id
    FROM claims c
    CROSS JOIN LATERAL (
      SELECT c.value->>'primary' AS user_id
      UNION SELECT c.value->>'assigned'
      UNION SELECT m->>'user_id'
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.value->'members') = 'array' THEN c.value->'members' ELSE '[]'::jsonb END) m
    ) u
    JOIN workspace_members wm ON wm.workspace_id = p_workspace AND wm.user_id::text = u.user_id
    JOIN workspaces w ON w.id = p_workspace
    WHERE c.workspace_id = p_workspace AND c.property = 'relationship_owner' AND c.invalid_at IS NULL
      AND coalesce(wm.personal_addresses, w.personal_addresses) = 'share'
  ),
  shared_free AS (
    SELECT f.entity_id FROM free_people f
    WHERE NOT EXISTS (SELECT 1 FROM personal p WHERE p.entity_id = f.entity_id)
      AND (f.entity_id IN (SELECT entity_id FROM business)
        OR f.entity_id IN (SELECT entity_id FROM with_work)
        OR f.entity_id IN (SELECT entity_id FROM owner_shares))
  ),
  people AS (
    SELECT entity_id FROM shared_work
    UNION SELECT entity_id FROM shared_free
    EXCEPT SELECT entity_id FROM kept_private
  )
  SELECT entity_id FROM people
  UNION
  -- A company is shared once one of its people is.
  SELECT r.to_entity_id
  FROM relationships r
  JOIN people p ON p.entity_id = r.from_entity_id
  JOIN entities e ON e.id = r.to_entity_id AND e.type = 'company'
  WHERE r.workspace_id = p_workspace AND r.type = 'works_at' AND r.valid_to IS NULL
    AND NOT EXISTS (SELECT 1 FROM kept_private k WHERE k.entity_id = r.to_entity_id);
$$;

-- Shared by hand, or by the rules above: what the lists mark Shared.
CREATE OR REPLACE FUNCTION public.shared_entity_ids(p_workspace uuid)
RETURNS TABLE (entity_id uuid)
LANGUAGE sql STABLE
SET search_path = public
AS $$
  SELECT c.entity_id FROM claims c
  WHERE c.workspace_id = p_workspace AND c.property = 'is_shared' AND c.invalid_at IS NULL AND c.value = 'true'::jsonb
  UNION
  SELECT entity_id FROM public.auto_shared_entity_ids(p_workspace);
$$;

-- ── What is private ─────────────────────────────────────────────────────────
-- As in 2026_11_03_private_entities.sql, with the shared set above in place of is_shared alone.
CREATE OR REPLACE FUNCTION public.private_entity_ids(p_workspace uuid, p_viewer uuid)
RETURNS TABLE (entity_id uuid, kind text)
LANGUAGE sql STABLE
SET search_path = public
AS $$
  WITH owner_rows AS (
    SELECT c.entity_id, u.user_id
    FROM claims c
    CROSS JOIN LATERAL (
      SELECT c.value->>'primary' AS user_id
      UNION SELECT c.value->>'assigned'
      UNION SELECT m->>'user_id'
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(c.value->'members') = 'array' THEN c.value->'members' ELSE '[]'::jsonb END) m
    ) u
    WHERE c.workspace_id = p_workspace
      AND c.property = 'relationship_owner'
      AND c.invalid_at IS NULL
      AND u.user_id IS NOT NULL AND u.user_id <> ''
  ),
  owners AS (
    SELECT entity_id, user_id FROM owner_rows
    UNION
    SELECT r.to_entity_id, o.user_id
    FROM owner_rows o
    JOIN relationships r ON r.workspace_id = p_workspace AND r.from_entity_id = o.entity_id
      AND r.type IN ('works_at', 'belongs_to') AND r.valid_to IS NULL
  ),
  company AS (
    SELECT i.entity_id FROM entity_identifiers i
    WHERE i.workspace_id = p_workspace AND i.kind IN ('hubspot', 'salesforce', 'pipedrive', 'attio', 'crm')
    UNION
    SELECT entity_id FROM public.shared_entity_ids(p_workspace)
  ),
  hidden AS (
    SELECT o.entity_id
    FROM owners o
    WHERE NOT EXISTS (SELECT 1 FROM company k WHERE k.entity_id = o.entity_id)
    GROUP BY o.entity_id
    HAVING p_viewer IS NULL OR NOT bool_or(o.user_id = p_viewer::text)
  ),
  hidden_deals AS (
    SELECT DISTINCT r.from_entity_id AS entity_id
    FROM relationships r
    JOIN hidden h ON h.entity_id = r.to_entity_id
    JOIN entities e ON e.id = r.from_entity_id AND e.type = 'deal'
    WHERE r.workspace_id = p_workspace AND r.type = 'belongs_to' AND r.valid_to IS NULL
      AND NOT EXISTS (SELECT 1 FROM company k WHERE k.entity_id = r.from_entity_id)
  )
  SELECT h.entity_id, CASE e.type WHEN 'company' THEN 'account' WHEN 'person' THEN 'person' ELSE e.type END
  FROM hidden h JOIN entities e ON e.id = h.entity_id
  WHERE e.type IN ('company', 'person')
  UNION ALL
  SELECT d.entity_id, 'deal' FROM hidden_deals d;
$$;

REVOKE ALL ON FUNCTION public.is_free_email_domain(text) FROM anon, authenticated, public;
REVOKE ALL ON FUNCTION public.auto_shared_entity_ids(uuid) FROM anon, authenticated, public;
REVOKE ALL ON FUNCTION public.shared_entity_ids(uuid) FROM anon, authenticated, public;
REVOKE ALL ON FUNCTION public.private_entity_ids(uuid, uuid) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.is_free_email_domain(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.auto_shared_entity_ids(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.shared_entity_ids(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.private_entity_ids(uuid, uuid) TO service_role;
