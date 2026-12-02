-- Personal is private (GET-1143). Which records a viewer may NOT see because they are someone
-- else's personal ones. Read-only: a function, no table, no write.
--
-- A record is PERSONAL when it is not in the synced CRM (a CRM identifier) and has not been shared
-- (an is_shared claim, GET-1139). A personal record belongs to every seat whose own data brought it
-- in, and to whoever was assigned it or created it: the members, primary and assigned of its
-- relationship_owner claim. A company also belongs to the owners of its people, and a deal follows
-- its account. A record nobody owns is nobody's personal record, so it is not hidden.
--
-- p_viewer is the reader. NULL reads as the team (a workspace key, an aggregate everyone sees): it
-- owns nothing, so every personal record is hidden from it.
--
-- Returns the hidden ids and what they are ('account' | 'person' | 'deal'), so a list can tell how
-- many of its own kind it lost.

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
  -- A company belongs to whoever owns one of its people.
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
    SELECT c.entity_id FROM claims c
    WHERE c.workspace_id = p_workspace AND c.property = 'is_shared' AND c.invalid_at IS NULL AND c.value = 'true'::jsonb
  ),
  hidden AS (
    SELECT o.entity_id
    FROM owners o
    WHERE NOT EXISTS (SELECT 1 FROM company k WHERE k.entity_id = o.entity_id)
    GROUP BY o.entity_id
    HAVING p_viewer IS NULL OR NOT bool_or(o.user_id = p_viewer::text)
  ),
  -- A deal on a hidden account is hidden with it, unless the deal itself is in the CRM.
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

REVOKE ALL ON FUNCTION public.private_entity_ids(uuid, uuid) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.private_entity_ids(uuid, uuid) TO service_role;
