-- The memory layer: "Not them" (GET-1152, follow-up to 2026_11_03_memory_functions.sql).
--
-- A person can say a mention is not the record it was linked to. The mention goes back to
-- unresolved with method 'rejected', and the record they turned down is kept on the row in
-- rejected_entity_ids. Nothing else is written: no alias, no negative alias, nothing another
-- resolution reads to link.
--
-- replace_memory_mentions now carries a rejection forward the way it carries a confirmation: on a
-- re-read of the same source, a new row with the same spoken name and kind keeps the turned-down
-- records, and if resolution picked one of them again the row stays unresolved ('rejected'). A
-- confirmation still wins over everything (a person who later says "yes, it's Rowan" is final).
--
-- Re-runnable. Server-only: execute is granted to service_role alone.

ALTER TABLE public.memory_mentions ADD COLUMN IF NOT EXISTS rejected_entity_ids uuid[] NOT NULL DEFAULT '{}';

ALTER TABLE public.memory_mentions DROP CONSTRAINT IF EXISTS memory_mentions_method_check;
ALTER TABLE public.memory_mentions ADD CONSTRAINT memory_mentions_method_check
  CHECK (method IN ('identifier', 'alias', 'judge', 'confirmed', 'rejected', 'none', 'not_linkable'));

CREATE OR REPLACE FUNCTION public.replace_memory_mentions(
  p_workspace uuid, p_source_kind text, p_source_id text, p_rows jsonb
)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_confirmed jsonb;
  v_rejected jsonb;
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

  -- Every record turned down for a spoken name and kind in this source.
  SELECT COALESCE(jsonb_agg(jsonb_build_object('k', k, 'mention_kind', mention_kind, 'ids', ids)), '[]'::jsonb)
    INTO v_rejected
  FROM (
    SELECT lower(spoken_name) AS k, mention_kind, array_agg(DISTINCT rid) AS ids
    FROM memory_mentions, unnest(rejected_entity_ids) AS rid
    WHERE workspace_id = p_workspace AND source_kind = p_source_kind AND source_id = p_source_id
    GROUP BY lower(spoken_name), mention_kind
  ) r;

  DELETE FROM memory_mentions
  WHERE workspace_id = p_workspace AND source_kind = p_source_kind AND source_id = p_source_id;

  INSERT INTO memory_mentions (
    workspace_id, owner_user_id, source_kind, source_id, document_id, channel, source_title,
    spoken_name, mention_kind, quote, why, share, speaker, speaker_uncertain, line_start, line_end,
    said_at, happened_at, standing, visibility, sensitive, resolved_entity_id, tier, method, evidence, confidence,
    rejected_entity_ids
  )
  SELECT
    p_workspace, r.owner_user_id, p_source_kind, p_source_id, r.document_id, COALESCE(r.channel, 'call'), r.source_title,
    r.spoken_name, r.mention_kind, r.quote, r.why, COALESCE(r.share, 'main'), r.speaker, COALESCE(r.speaker_uncertain, false),
    r.line_start, r.line_end, r.said_at, r.happened_at, COALESCE(r.standing, 'first_hand'), COALESCE(r.visibility, 'personal'),
    COALESCE(r.sensitive, false),
    CASE WHEN keep.entity IS NOT NULL THEN keep.entity WHEN turned_down THEN NULL ELSE r.resolved_entity_id END,
    CASE WHEN keep.entity IS NOT NULL THEN 'linked' WHEN turned_down THEN 'unresolved' ELSE COALESCE(r.tier, 'unresolved') END,
    CASE WHEN keep.entity IS NOT NULL THEN 'confirmed' WHEN turned_down THEN 'rejected' ELSE COALESCE(r.method, 'none') END,
    r.evidence,
    CASE WHEN keep.entity IS NOT NULL THEN 1 WHEN turned_down THEN NULL ELSE r.confidence END,
    COALESCE(no.ids, '{}')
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
  ) keep ON true
  LEFT JOIN LATERAL (
    SELECT ARRAY(SELECT jsonb_array_elements_text(x->'ids'))::uuid[] AS ids
    FROM jsonb_array_elements(v_rejected) x
    WHERE x->>'k' = lower(r.spoken_name) AND x->>'mention_kind' = r.mention_kind
    LIMIT 1
  ) no ON true
  CROSS JOIN LATERAL (
    SELECT (r.resolved_entity_id IS NOT NULL AND r.resolved_entity_id = ANY (COALESCE(no.ids, '{}'))) AS turned_down
  ) t;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION public.replace_memory_mentions(uuid, text, text, jsonb) FROM anon, authenticated, public;
GRANT EXECUTE ON FUNCTION public.replace_memory_mentions(uuid, text, text, jsonb) TO service_role;
