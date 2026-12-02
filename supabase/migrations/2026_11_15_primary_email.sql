-- A person's primary email (GET-1358). NOT APPLIED: apply by hand, then regenerate the baseline
-- (scripts/check-schema-baseline.sh regenerate).
--
-- A person can hold several active email identifiers (a merge brings the other record's along, a
-- teammate adds a second address on the record). The contacts view showed ONE of them with
-- `LIMIT 1` and no order, so which address the record and the lists showed was up to the planner.
-- The record page can now mark one as the primary (apps/api/src/lib/contactEmails.mjs): this adds
-- the flag and makes the view show the flagged address, else the oldest.
--
-- Idempotent. The view is patched with a regex over its live definition, as
-- 2026_09_08_activity_and_company_view_fixes.sql does; the column list and order do not change, so
-- the INSTEAD OF triggers keep matching. CREATE OR REPLACE VIEW drops reloptions, so
-- security_invoker is set again after (2026_10_07_contacts_security_invoker.sql).

ALTER TABLE public.entity_identifiers ADD COLUMN IF NOT EXISTS is_primary boolean NOT NULL DEFAULT false;

-- No unique index on the flag on purpose: a merge moves the other record's identifiers over, flag
-- and all, and a unique violation there would leave an address behind on the merged record. Two
-- flagged addresses still read deterministically (the older one); the app keeps one flagged.

DO $mig$
DECLARE
  d text;
  p_email text := '(entity_identifiers\.kind = ''email''::text\)? AND \(?entity_identifiers\.status = ''active''::text\)*)\s+LIMIT 1\) AS email,';
BEGIN
  d := pg_get_viewdef('public.contacts', true);
  IF d ~ 'is_primary DESC' THEN
    RAISE NOTICE 'contacts.email already orders by is_primary';
  ELSIF d !~ p_email THEN
    RAISE EXCEPTION 'contacts email anchor not found';
  ELSE
    d := regexp_replace(d, p_email,
      '\1 ORDER BY entity_identifiers.is_primary DESC, entity_identifiers.first_seen_at LIMIT 1) AS email,');
    EXECUTE 'CREATE OR REPLACE VIEW public.contacts AS ' || d;
  END IF;
END $mig$;

ALTER VIEW public.contacts SET (security_invoker = on);
