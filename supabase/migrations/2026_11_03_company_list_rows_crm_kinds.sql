-- Company Brain listed one account of a HubSpot workspace's thousands (GET-1087). The view asked for
-- the identifier a CRM person carries ('hubspot'), and a CRM company carries its own kind
-- ('hubspot_company', 'salesforce_account', 'pipedrive_org', 'attio_company'), as a deal does
-- ('deal_hubspot'). Any identifier a CRM wrote now counts.
--
-- A deal is the company's when it came from the CRM or its account is the company's (in the CRM, or
-- shared). A deal on someone's own network account stays on their Home.
CREATE OR REPLACE VIEW public.company_list_rows WITH (security_invoker = on) AS
SELECT r.*
FROM public.entity_list_rows r
WHERE EXISTS (
    SELECT 1 FROM public.entity_identifiers i
    WHERE i.workspace_id = r.workspace_id AND i.entity_id = r.entity_id
      AND (i.kind = 'crm' OR i.kind ~ '^(deal_)?(hubspot|salesforce|pipedrive|attio)')
      AND i.kind NOT LIKE '%owner%'
  )
  OR EXISTS (
    SELECT 1 FROM public.claims c
    WHERE c.workspace_id = r.workspace_id AND c.entity_id = r.entity_id
      AND c.property = 'is_shared' AND c.invalid_at IS NULL AND c.value = 'true'::jsonb
  )
  OR (r.kind = 'deal' AND r.company_id IS NOT NULL AND (
    EXISTS (
      SELECT 1 FROM public.entity_identifiers i
      WHERE i.workspace_id = r.workspace_id AND i.entity_id = r.company_id
        AND (i.kind = 'crm' OR i.kind ~ '^(hubspot|salesforce|pipedrive|attio)')
        AND i.kind NOT LIKE '%owner%'
    )
    OR EXISTS (
      SELECT 1 FROM public.claims c
      WHERE c.workspace_id = r.workspace_id AND c.entity_id = r.company_id
        AND c.property = 'is_shared' AND c.invalid_at IS NULL AND c.value = 'true'::jsonb
    )
  ));

REVOKE ALL ON public.company_list_rows FROM anon, authenticated;
