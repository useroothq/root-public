-- A signal fired by a fact that was later re-read as no sale signal at all (GET-1171: a friend's
-- advice filed as a churn risk, a partner's pricing talk as a budget) is archived, never deleted:
-- `archived_at` on account_signals, and the overview reads only the live ones. Same function body
-- as 2026_10_15_account_overview.sql plus that one filter. Additive and safe to re-run.
BEGIN;

ALTER TABLE public.account_signals ADD COLUMN IF NOT EXISTS archived_at timestamptz;

CREATE OR REPLACE FUNCTION public.account_overview(p_workspace_id uuid, p_ids uuid[])
RETURNS TABLE(id uuid, deal_count bigint, won_deals bigint, lost_deals bigint, latest_signal jsonb)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = public AS $$
  SELECT a.entity_id,
    (SELECT count(*) FROM entity_list_rows d WHERE d.workspace_id = p_workspace_id AND d.kind = 'deal' AND d.company_id = a.entity_id),
    (SELECT count(*) FROM deal_outcomes o WHERE o.workspace_id = p_workspace_id AND o.entity_id = a.entity_id AND o.outcome = 'won'),
    (SELECT count(*) FROM deal_outcomes o WHERE o.workspace_id = p_workspace_id AND o.entity_id = a.entity_id AND o.outcome = 'lost'),
    (SELECT jsonb_build_object('kind', s.kind, 'title', s.title, 'content', left(s.content, 500), 'quote', left(s.quote, 500),
                               'at', s.occurred_at, 'entity_id', s.entity_id, 'claim_property', s.claim_property)
     FROM account_signals s WHERE s.workspace_id = p_workspace_id AND s.account_id = a.entity_id AND s.team_readable IS TRUE
       AND s.archived_at IS NULL
     ORDER BY (s.kind = 'next_step'), s.occurred_at DESC NULLS LAST, s.detected_at DESC LIMIT 1)
  FROM entity_list_rows a WHERE a.workspace_id = p_workspace_id AND a.kind = 'account' AND a.entity_id = ANY(p_ids);
$$;
REVOKE ALL ON FUNCTION public.account_overview(uuid, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.account_overview(uuid, uuid[]) TO service_role;

COMMIT;
