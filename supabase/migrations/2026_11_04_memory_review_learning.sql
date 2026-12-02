-- Review that learns (GET-1157, follow-up to 2026_11_04_memory_not_on_file.sql): every answer makes
-- the next review smaller. Code: packages/core/src/memory/learning.ts.
--
-- memory_mentions.match_kind        the retrieval match behind a pick (first_name, sound, variant,
--                                   attribute, remembered, …), so an answer can be counted per kind.
-- memory_mentions.from_title        the mention's only "quote" was the source's title ("Claire <> Avery"):
--                                   never a review row of its own.
-- method 'history'                  linked on its own because this kind of match has nearly always been
--                                   answered Yes in this workspace. Undone with Not them like any link.
-- entity_aliases.context_entity_ids the records a confirmed alias was confirmed alongside (the other
--                                   people and accounts linked on that conversation). With any, the alias
--                                   decides only while one of them is in the conversation; elsewhere the
--                                   judge still asks. Empty: holds wherever its scope does, as before.
-- entity_alias_rejections           "Not them", remembered: this record is never offered for this name
--                                   again in the answerer's own resolutions (user_id). Personal memory is
--                                   private by default; user_id null (workspace-wide) is reserved for
--                                   later. A later Yes by the same person deletes it.
-- memory_review_answers             one row per Review answer, with the match kind that produced the
--                                   question ('descriptor' for a group), for per-workspace yes-rates.
--
-- replace_memory_mentions and update_memory_resolution are redefined to carry the new columns and to
-- accept 'history'. Re-runnable. Server-only: RLS on with no policies, execute for service_role alone.

ALTER TABLE public.memory_mentions ADD COLUMN IF NOT EXISTS match_kind text;
ALTER TABLE public.memory_mentions ADD COLUMN IF NOT EXISTS from_title boolean NOT NULL DEFAULT false;

ALTER TABLE public.memory_mentions DROP CONSTRAINT IF EXISTS memory_mentions_method_check;
ALTER TABLE public.memory_mentions ADD CONSTRAINT memory_mentions_method_check
  CHECK (method IN ('identifier', 'alias', 'judge', 'confirmed', 'rejected', 'none', 'not_linkable', 'history'));

ALTER TABLE public.entity_aliases ADD COLUMN IF NOT EXISTS context_entity_ids uuid[] NOT NULL DEFAULT '{}';

CREATE TABLE IF NOT EXISTS public.entity_alias_rejections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  -- Whose answer: it holds for their resolutions only. Null: workspace-wide (reserved, not written yet).
  user_id uuid,
  entity_id uuid NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  entity_kind text CHECK (entity_kind IN ('person', 'company')),
  spoken text NOT NULL,
  normalized text NOT NULL,
  -- Where it was turned down (the records linked on that conversation), for the audit.
  context_entity_ids uuid[] NOT NULL DEFAULT '{}',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- One entry per person, record and name ("no user" counts as one key).
CREATE UNIQUE INDEX IF NOT EXISTS entity_alias_rejections_unique
  ON public.entity_alias_rejections (workspace_id, entity_id, normalized, COALESCE(user_id, '00000000-0000-0000-0000-000000000000'::uuid));
CREATE INDEX IF NOT EXISTS entity_alias_rejections_normalized_idx
  ON public.entity_alias_rejections (workspace_id, normalized);

ALTER TABLE public.entity_alias_rejections ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.memory_review_answers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  owner_user_id uuid,
  match_kind text NOT NULL DEFAULT 'unknown',
  verdict text NOT NULL CHECK (verdict IN ('yes', 'no')),
  -- The record the question proposed.
  entity_id uuid REFERENCES public.entities(id) ON DELETE SET NULL,
  mention_ids uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS memory_review_answers_workspace_idx
  ON public.memory_review_answers (workspace_id, created_at DESC);

ALTER TABLE public.memory_review_answers ENABLE ROW LEVEL SECURITY;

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
    rejected_entity_ids, match_kind, from_title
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
    COALESCE(no.ids, '{}'),
    r.match_kind,
    COALESCE(r.from_title, false)
  FROM jsonb_to_recordset(COALESCE(p_rows, '[]'::jsonb)) AS r(
    owner_user_id uuid, document_id uuid, channel text, source_title text, spoken_name text, mention_kind text,
    quote text, why text, share text, speaker text, speaker_uncertain boolean, line_start integer, line_end integer,
    said_at timestamptz, happened_at timestamptz, standing text, visibility text, sensitive boolean,
    resolved_entity_id uuid, tier text, method text, evidence text, confidence real, match_kind text, from_title boolean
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

CREATE OR REPLACE FUNCTION public.update_memory_resolution(p_workspace uuid, p_rows jsonb)
RETURNS integer
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_changed integer;
BEGIN
  -- A better link: up a tier, on a record nobody turned down for this mention, over no confirmation.
  -- 'history' is a link calibration made (GET-1157).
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
    AND r.method IN ('alias', 'identifier', 'judge', 'history')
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
