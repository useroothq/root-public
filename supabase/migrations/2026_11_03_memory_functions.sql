-- The memory layer's server functions (GET-1152, follow-up to 2026_11_03_memory_mentions.sql).
--
-- replace_memory_mentions  one source's mentions, rewritten in one transaction under an advisory
--                          lock on that source, so two runs of the same call never interleave and
--                          a failed insert never leaves the call with no mentions. Always rewrites:
--                          zero new rows deletes the stale ones. A link a person confirmed
--                          (method 'confirmed') carries forward onto the new row with the same
--                          spoken name and kind, unless that row is a joke, hypothetical or agenda line.
-- memory_for_entity        one record's Memory in one query: the record, the records merged into it,
--                          and for a company its people (and theirs). The caller filters people the
--                          reader may not see; this applies the row rules (tier, standing, owner).
-- Unlinked is unresolved   a trigger resets the tier when resolved_entity_id goes null (a deleted
--                          record's ON DELETE SET NULL included), and a CHECK holds it.
--
-- Re-runnable. Server-only: execute is granted to service_role alone.

CREATE OR REPLACE FUNCTION public.memory_mentions_unlinked_is_unresolved()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.resolved_entity_id IS NULL AND NEW.tier <> 'unresolved' THEN
    NEW.tier := 'unresolved';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS memory_mentions_unlinked_is_unresolved ON public.memory_mentions;
CREATE TRIGGER memory_mentions_unlinked_is_unresolved
  BEFORE INSERT OR UPDATE ON public.memory_mentions
  FOR EACH ROW EXECUTE FUNCTION public.memory_mentions_unlinked_is_unresolved();

ALTER TABLE public.memory_mentions DROP CONSTRAINT IF EXISTS memory_mentions_linked_has_entity;
ALTER TABLE public.memory_mentions ADD CONSTRAINT memory_mentions_linked_has_entity
  CHECK (tier = 'unresolved' OR resolved_entity_id IS NOT NULL);

CREATE OR REPLACE FUNCTION public.replace_memory_mentions(
  p_workspace uuid, p_source_kind text, p_source_id text, p_rows jsonb
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_confirmed jsonb;
  v_count integer;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('memory_mentions|' || p_workspace::text || '|' || p_source_kind || '|' || p_source_id));

  SELECT COALESCE(jsonb_agg(jsonb_build_object('k', k, 'mention_kind', mention_kind, 'entity', resolved_entity_id)), '[]'::jsonb)
    INTO v_confirmed
  FROM (
    SELECT DISTINCT ON (lower(spoken_name), mention_kind) lower(spoken_name) AS k, mention_kind, resolved_entity_id
    FROM memory_mentions
    WHERE workspace_id = p_workspace AND source_kind = p_source_kind AND source_id = p_source_id
      AND method = 'confirmed' AND resolved_entity_id IS NOT NULL
    ORDER BY lower(spoken_name), mention_kind, created_at DESC
  ) c;

  DELETE FROM memory_mentions
  WHERE workspace_id = p_workspace AND source_kind = p_source_kind AND source_id = p_source_id;

  INSERT INTO memory_mentions (
    workspace_id, owner_user_id, source_kind, source_id, document_id, channel, source_title,
    spoken_name, mention_kind, quote, why, share, speaker, speaker_uncertain, line_start, line_end,
    said_at, happened_at, standing, visibility, sensitive, resolved_entity_id, tier, method, evidence, confidence
  )
  SELECT
    p_workspace, r.owner_user_id, p_source_kind, p_source_id, r.document_id, COALESCE(r.channel, 'call'), r.source_title,
    r.spoken_name, r.mention_kind, r.quote, r.why, COALESCE(r.share, 'main'), r.speaker, COALESCE(r.speaker_uncertain, false),
    r.line_start, r.line_end, r.said_at, r.happened_at, COALESCE(r.standing, 'first_hand'), COALESCE(r.visibility, 'personal'),
    COALESCE(r.sensitive, false),
    CASE WHEN keep.entity IS NOT NULL THEN keep.entity ELSE r.resolved_entity_id END,
    CASE WHEN keep.entity IS NOT NULL THEN 'linked' ELSE COALESCE(r.tier, 'unresolved') END,
    CASE WHEN keep.entity IS NOT NULL THEN 'confirmed' ELSE COALESCE(r.method, 'none') END,
    r.evidence,
    CASE WHEN keep.entity IS NOT NULL THEN 1 ELSE r.confidence END
  FROM jsonb_to_recordset(COALESCE(p_rows, '[]'::jsonb)) AS r(
    owner_user_id uuid, document_id uuid, channel text, source_title text, spoken_name text, mention_kind text,
    quote text, why text, share text, speaker text, speaker_uncertain boolean, line_start integer, line_end integer,
    said_at timestamptz, happened_at timestamptz, standing text, visibility text, sensitive boolean,
    resolved_entity_id uuid, tier text, method text, evidence text, confidence real
  )
  LEFT JOIN LATERAL (
    SELECT (c->>'entity')::uuid AS entity
    FROM jsonb_array_elements(v_confirmed) c
    WHERE c->>'k' = lower(r.spoken_name) AND c->>'mention_kind' = r.mention_kind
      AND COALESCE(r.standing, 'first_hand') NOT IN ('joke', 'hypothetical', 'agenda')
    LIMIT 1
  ) keep ON true;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_memory_mentions(uuid, text, text, jsonb) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.replace_memory_mentions(uuid, text, text, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION public.memory_for_entity(
  p_workspace uuid, p_entity uuid, p_viewer uuid, p_channels text[] DEFAULT NULL, p_limit integer DEFAULT 100
)
RETURNS SETOF public.memory_mentions
LANGUAGE sql STABLE
SET search_path = public
AS $$
  WITH RECURSIVE base AS (
    SELECT p_entity AS id
    UNION
    -- A company's people.
    SELECT r.from_entity_id
    FROM relationships r
    JOIN entities co ON co.id = p_entity AND co.type = 'company'
    JOIN entities pe ON pe.id = r.from_entity_id AND pe.type = 'person'
    WHERE r.workspace_id = p_workspace AND r.to_entity_id = p_entity
      AND r.type IN ('works_at', 'belongs_to') AND r.valid_to IS NULL
  ),
  ids AS (
    SELECT id FROM base
    UNION
    -- Records merged into any of them, however many merges deep.
    SELECT e.id FROM entities e JOIN ids ON e.merged_into = ids.id WHERE e.workspace_id = p_workspace
  )
  SELECT m.*
  FROM memory_mentions m
  JOIN ids ON ids.id = m.resolved_entity_id
  WHERE m.workspace_id = p_workspace
    AND m.tier IN ('linked', 'probably')
    AND m.standing NOT IN ('hypothetical', 'joke', 'agenda')
    AND (m.visibility = 'shared' OR (p_viewer IS NOT NULL AND m.owner_user_id = p_viewer))
    AND (p_channels IS NULL OR m.channel = ANY (p_channels))
  ORDER BY m.said_at DESC NULLS LAST, m.created_at DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 200);
$$;

REVOKE ALL ON FUNCTION public.memory_for_entity(uuid, uuid, uuid, text[], integer) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.memory_for_entity(uuid, uuid, uuid, text[], integer) TO service_role;
