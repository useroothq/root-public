-- The memory layer's cold start (GET-1152, follow-up to 2026_11_03_memory_reject.sql).
--
-- A backfill starts with an empty memory: a mention read early ("the London team", "Tia") has nobody
-- to resolve to until later calls fill in the profiles. A later pass (packages/core/src/memory/pending.ts)
-- re-resolves every open mention from what is stored, and what is still open is grouped across
-- sources for one question per group (groups.ts).
--
-- memory_mentions.retry_key     what an open mention was last judged against (its candidates and
--                               scope, fingerprinted). The pass skips a mention whose key has not
--                               changed, so a nightly run over an unchanged memory asks the model nothing.
-- update_memory_resolution      the pass's writes, in place. A row only moves up (unresolved → probably
--                               → linked); never a confirmed row, never onto a record turned down for it
--                               (rejected_entity_ids), never a joke, hypothetical or agenda line. Running
--                               it twice changes nothing.
-- memory_review_groups          open mentions grouped by shared descriptors, per owner, with one
--                               proposed record (or none: "new person?"). Personal like the mentions
--                               it holds: read only by its owner, through the service role.
-- replace_memory_review_groups  one owner's open groups, rewritten in one transaction. An answered
--                               group is never asked again, nor any group inside it, unless it now
--                               proposes a different record.
--
-- Re-runnable. Server-only: execute is granted to service_role alone.

ALTER TABLE public.memory_mentions ADD COLUMN IF NOT EXISTS retry_key text;

CREATE INDEX IF NOT EXISTS memory_mentions_open_idx
  ON public.memory_mentions (workspace_id, owner_user_id, said_at) WHERE tier IN ('probably', 'unresolved');

CREATE OR REPLACE FUNCTION public.memory_tier_rank(p_tier text)
RETURNS integer
LANGUAGE sql IMMUTABLE
SET search_path = public
AS $$
  SELECT CASE p_tier WHEN 'linked' THEN 2 WHEN 'probably' THEN 1 ELSE 0 END;
$$;

CREATE OR REPLACE FUNCTION public.update_memory_resolution(p_workspace uuid, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_changed integer;
BEGIN
  -- A better link: up a tier, on a record nobody turned down for this mention, over no confirmation.
  UPDATE memory_mentions m SET
    resolved_entity_id = r.resolved_entity_id,
    tier = r.tier,
    method = r.method,
    evidence = r.evidence,
    confidence = r.confidence,
    retry_key = COALESCE(r.retry_key, m.retry_key)
  FROM jsonb_to_recordset(COALESCE(p_rows, '[]'::jsonb)) AS r(
    id uuid, resolve boolean, resolved_entity_id uuid, tier text, method text, evidence text, confidence real, retry_key text
  )
  WHERE m.id = r.id AND m.workspace_id = p_workspace
    AND COALESCE(r.resolve, false)
    AND m.method <> 'confirmed'
    AND m.tier IN ('probably', 'unresolved')
    AND m.standing NOT IN ('joke', 'hypothetical', 'agenda')
    AND r.resolved_entity_id IS NOT NULL
    AND r.tier IN ('linked', 'probably')
    AND r.method IN ('alias', 'identifier', 'judge')
    AND NOT (r.resolved_entity_id = ANY (COALESCE(m.rejected_entity_ids, '{}')))
    AND memory_tier_rank(r.tier) > memory_tier_rank(m.tier);
  GET DIAGNOSTICS v_changed = ROW_COUNT;

  -- Judged again, nothing better: remember what it was judged against.
  UPDATE memory_mentions m SET retry_key = r.retry_key
  FROM jsonb_to_recordset(COALESCE(p_rows, '[]'::jsonb)) AS r(id uuid, retry_key text)
  WHERE m.id = r.id AND m.workspace_id = p_workspace
    AND r.retry_key IS NOT NULL
    AND m.retry_key IS DISTINCT FROM r.retry_key
    AND m.method <> 'confirmed'
    AND m.tier IN ('probably', 'unresolved')
    AND m.standing NOT IN ('joke', 'hypothetical', 'agenda');

  RETURN v_changed;
END;
$$;

REVOKE ALL ON FUNCTION public.update_memory_resolution(uuid, jsonb) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.update_memory_resolution(uuid, jsonb) TO service_role;

CREATE TABLE IF NOT EXISTS public.memory_review_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  owner_user_id uuid NOT NULL,
  -- The group's identity: a fingerprint of its sorted mention ids and its candidate (groups.ts groupKey).
  group_key text NOT NULL,
  mention_kind text NOT NULL CHECK (mention_kind IN ('person', 'company')),
  mention_ids uuid[] NOT NULL,
  -- What its mentions share ("place:london", "term:pe"), strongest first.
  descriptors text[] NOT NULL DEFAULT '{}',
  candidate_entity_id uuid REFERENCES public.entities(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'accepted', 'rejected')),
  created_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS memory_review_groups_key
  ON public.memory_review_groups (workspace_id, owner_user_id, group_key);
CREATE INDEX IF NOT EXISTS memory_review_groups_open_idx
  ON public.memory_review_groups (workspace_id, owner_user_id, created_at DESC) WHERE status = 'open';

ALTER TABLE public.memory_review_groups ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION public.replace_memory_review_groups(p_workspace uuid, p_owner uuid, p_groups jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_open integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('memory_review_groups|' || p_workspace::text || '|' || p_owner::text));

  -- Open groups no longer proposed: gone (their mentions were linked, or regrouped).
  DELETE FROM memory_review_groups g
  WHERE g.workspace_id = p_workspace AND g.owner_user_id = p_owner AND g.status = 'open'
    AND g.group_key NOT IN (SELECT x->>'group_key' FROM jsonb_array_elements(COALESCE(p_groups, '[]'::jsonb)) x);

  INSERT INTO memory_review_groups (workspace_id, owner_user_id, group_key, mention_kind, mention_ids, descriptors, candidate_entity_id)
  SELECT p_workspace, p_owner, r.group_key, r.mention_kind, r.mention_ids, COALESCE(r.descriptors, '{}'), r.candidate_entity_id
  FROM jsonb_to_recordset(COALESCE(p_groups, '[]'::jsonb)) AS r(
    group_key text, mention_kind text, mention_ids uuid[], descriptors text[], candidate_entity_id uuid
  )
  -- Only the owner's own mentions.
  WHERE NOT EXISTS (
    SELECT 1 FROM unnest(r.mention_ids) AS mid
    WHERE NOT EXISTS (SELECT 1 FROM memory_mentions mm WHERE mm.id = mid AND mm.workspace_id = p_workspace AND mm.owner_user_id = p_owner)
  )
  -- Answered already: these mentions, or more, were accepted, or turned down for this same record.
  AND NOT EXISTS (
    SELECT 1 FROM memory_review_groups a
    WHERE a.workspace_id = p_workspace AND a.owner_user_id = p_owner AND a.status <> 'open'
      AND r.mention_ids <@ a.mention_ids
      AND (a.status = 'accepted' OR r.candidate_entity_id IS NULL OR r.candidate_entity_id IS NOT DISTINCT FROM a.candidate_entity_id)
  )
  ON CONFLICT (workspace_id, owner_user_id, group_key) DO UPDATE
    SET descriptors = EXCLUDED.descriptors, candidate_entity_id = EXCLUDED.candidate_entity_id
    WHERE memory_review_groups.status = 'open';

  SELECT count(*) INTO v_open FROM memory_review_groups
  WHERE workspace_id = p_workspace AND owner_user_id = p_owner AND status = 'open';
  RETURN v_open;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_memory_review_groups(uuid, uuid, jsonb) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.replace_memory_review_groups(uuid, uuid, jsonb) TO service_role;
