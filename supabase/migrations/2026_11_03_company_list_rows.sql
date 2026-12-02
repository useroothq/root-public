-- What Company Brain lists (GET-1139): an account or person in the synced CRM, or shared by a member
-- with an is_shared claim. Same columns as entity_list_rows, so a list reads either one. Read-only.
CREATE OR REPLACE VIEW public.company_list_rows WITH (security_invoker = on) AS
SELECT r.*
FROM public.entity_list_rows r
WHERE EXISTS (
    SELECT 1 FROM public.entity_identifiers i
    WHERE i.workspace_id = r.workspace_id AND i.entity_id = r.entity_id
      AND i.kind IN ('hubspot', 'salesforce', 'pipedrive', 'attio', 'crm')
  )
  OR EXISTS (
    SELECT 1 FROM public.claims c
    WHERE c.workspace_id = r.workspace_id AND c.entity_id = r.entity_id
      AND c.property = 'is_shared' AND c.invalid_at IS NULL AND c.value = 'true'::jsonb
  );

REVOKE ALL ON public.company_list_rows FROM anon, authenticated;
