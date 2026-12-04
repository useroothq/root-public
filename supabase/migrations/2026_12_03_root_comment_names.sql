-- Schema comments that still named the product by its old names (GET-1768). Comments only: no
-- table, column, function or row changes. Safe to re-run.

COMMENT ON FUNCTION public.normalise_identifier(p_kind text, p_value text) IS 'Canonical form of an identifier value, by kind. Mirrors normaliseIdentifier() in @useroothq/core. Applied by a BEFORE INSERT OR UPDATE trigger so no write path can bypass it.';

COMMENT ON COLUMN public.entity_list_rows.cs IS 'Account-health facts as the CRM keeps them, keyed without the cs. prefix (status, mrr, active_users_30d, upgrade_value, owner_email, ...). Projected from cs.* claims by refresh_list_chunk. NULL for any account that is not a customer. Never written by Root: every key here is a field in the customer''s own CRM.';

COMMENT ON COLUMN public.entity_list_rows.deal_health_score IS 'Deal rows only: Root deal health 0-100 for an OPEN deal, the same number the deal page computes. Written by the worker (dealHealthRefresh.mjs), never by refresh_list_chunk. NULL until scored, and for any deal the deal page does not read as open.';

COMMENT ON TABLE public.personal_workspaces IS 'Per-member personal-workspace source config: none (Root-native), github (repo+branch+path), or local (paired via the CLI daemon). The connected source is canonical.';
