-- Fast record lists and dashboards (GET-1247). A custom object's records used to take ~250 sequential
-- PostgREST calls (entities paged, names and values and links in 200-id chunks, each paged by 1,000),
-- tens of seconds for a few thousand records. These functions answer a page, the whole list, or an aggregate in ONE
-- round trip (the API adds one more for lookups and rollups). Read-only, SECURITY INVOKER, server-only:
-- execute is granted to service_role alone, like account_overview. Re-runnable.
--
-- The API (apps/api/src/lib/recordQuery.mjs) turns what a person asked for into the shapes below
-- before calling, so the SQL never sees a field definition:
--
--   a key     {"kind":"name"} | {"kind":"created"} | {"kind":"field","prop":"field.status"}
--             | {"kind":"link","type":"link:shipment_port","dir":"out"|"in"}
--   a filter  key + {"op": contains|not_contains|is|is_not|empty|not_empty|gt|lt|after|before,
--                    "values": [lowercased text], "num": number, "ts": timestamptz text, "typed": bool}
--             (relative dates arrive absolute; a filter that needs a value and has none never arrives)
--   a sort    key + {"dir":"asc"|"desc"}   (at most three; empty values go last either way)
--
-- A value is read exactly as unwrap() in fieldRegistry.mjs reads it: {"value": x} is x. A link's
-- value is the names of its live, visible other ends. p_hidden carries the ids this caller may not
-- see (requestHidden: a teammate's personal records); they read as not linked, as in the route.
--
-- Filters and sorts never call a function per record that runs its own query: each key a request
-- uses is read for the whole object in one set-based query (records_keyvalues), then joined.

BEGIN;

-- ---- Value helpers: the app's fieldsModel.ts rules, in SQL ----

CREATE OR REPLACE FUNCTION public.record_unwrap(v jsonb)
RETURNS jsonb LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN jsonb_typeof(v) = 'object' AND v ? 'value' THEN v->'value' ELSE v END;
$$;

-- How a record reads by name (displayName): a person by first and last name, anything else by name.
CREATE OR REPLACE FUNCTION public.record_name_of(p_type text, p_name text, p_first text, p_last text)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE WHEN p_type = 'person'
    THEN coalesce(nullif(btrim(concat_ws(' ', nullif(btrim(p_first), ''), nullif(btrim(p_last), ''))), ''), p_name, '')
    ELSE coalesce(p_name, '') END;
$$;

CREATE OR REPLACE FUNCTION public.record_value_empty(v jsonb)
RETURNS boolean LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT v IS NULL OR jsonb_typeof(v) = 'null'
    OR (jsonb_typeof(v) = 'string' AND btrim(v #>> '{}') = '')
    OR (jsonb_typeof(v) = 'array' AND jsonb_array_length(v) = 0);
$$;

-- A value as a number the way the app reads one (toNum: commas, spaces and currency signs dropped), or null.
CREATE OR REPLACE FUNCTION public.record_value_num(v jsonb)
RETURNS numeric LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT CASE
    WHEN v IS NULL THEN NULL
    WHEN jsonb_typeof(v) = 'number' THEN (v #>> '{}')::numeric
    WHEN jsonb_typeof(v) = 'boolean' THEN CASE WHEN v = 'true'::jsonb THEN 1 ELSE 0 END
    WHEN jsonb_typeof(v) = 'string' AND regexp_replace(v #>> '{}', '[,\s$€£]', '', 'g') ~ '^[-+]?([0-9]+\.?[0-9]*|\.[0-9]+)([eE][-+]?[0-9]{1,3})?$'
      THEN regexp_replace(v #>> '{}', '[,\s$€£]', '', 'g')::numeric
    ELSE NULL END;
$$;

-- Text a value reads as: a list joined, null as ''.
CREATE OR REPLACE FUNCTION public.record_value_text(v jsonb, sep text DEFAULT ' ')
RETURNS text LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  IF v IS NULL OR jsonb_typeof(v) = 'null' THEN RETURN ''; END IF;
  IF jsonb_typeof(v) = 'array' THEN
    RETURN coalesce((SELECT string_agg(e #>> '{}', sep ORDER BY o) FROM jsonb_array_elements(v) WITH ORDINALITY a(e, o)), '');
  END IF;
  RETURN v #>> '{}';
END;
$$;

-- A value as a moment, when it reads as an ISO date or timestamp (anything else, or an impossible date, is null).
CREATE OR REPLACE FUNCTION public.record_value_ts(v jsonb)
RETURNS timestamptz LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
BEGIN
  IF jsonb_typeof(v) = 'string' AND (v #>> '{}') ~ '^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$' THEN
    RETURN (v #>> '{}')::timestamptz;
  END IF;
  RETURN NULL;
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

-- "is": a number field compares as numbers; anything else as lowercased text, true/false as Yes/No,
-- a list matching when any of its items does.
CREATE OR REPLACE FUNCTION public.record_value_is(v jsonb, f jsonb)
RETURNS boolean LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
BEGIN
  IF coalesce((f->>'typed')::boolean, false) THEN
    RETURN EXISTS (SELECT 1 FROM jsonb_array_elements_text(f->'values') w
                   WHERE public.record_value_num(v) = public.record_value_num(to_jsonb(w)));
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(v) = 'array' THEN v
                                            WHEN public.record_value_empty(v) THEN '[]'::jsonb ELSE jsonb_build_array(v) END) e
    WHERE (CASE WHEN e = 'true'::jsonb THEN 'yes' WHEN e = 'false'::jsonb THEN 'no' ELSE lower(e #>> '{}') END)
      IN (SELECT jsonb_array_elements_text(f->'values')));
END;
$$;

-- Whether a value passes one filter: the app's passes() in fieldsModel.ts.
CREATE OR REPLACE FUNCTION public.record_value_passes(v jsonb, f jsonb)
RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL SAFE AS $$
BEGIN
  RETURN CASE f->>'op'
    WHEN 'empty' THEN public.record_value_empty(v)
    WHEN 'not_empty' THEN NOT public.record_value_empty(v)
    WHEN 'contains' THEN strpos(lower(public.record_value_text(v)), coalesce(f->'values'->>0, '')) > 0
    WHEN 'not_contains' THEN strpos(lower(public.record_value_text(v)), coalesce(f->'values'->>0, '')) = 0
    WHEN 'is' THEN public.record_value_is(v, f)
    WHEN 'is_not' THEN NOT public.record_value_is(v, f)
    WHEN 'gt' THEN NOT public.record_value_empty(v) AND coalesce(public.record_value_num(v) > (f->>'num')::numeric, false)
    WHEN 'lt' THEN NOT public.record_value_empty(v) AND coalesce(public.record_value_num(v) < (f->>'num')::numeric, false)
    WHEN 'after' THEN NOT public.record_value_empty(v) AND coalesce(public.record_value_ts(v) > (f->>'ts')::timestamptz, false)
    WHEN 'before' THEN NOT public.record_value_empty(v) AND coalesce(public.record_value_ts(v) < (f->>'ts')::timestamptz, false)
    ELSE true END;
END;
$$;

-- The id a key is kept under in a key map.
CREATE OR REPLACE FUNCTION public.record_key_id(k jsonb)
RETURNS text LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
  SELECT concat_ws('|', k->>'kind', k->>'prop', k->>'type', k->>'dir');
$$;

-- ---- Set-based reads ----

-- How these ids read: their object and name, the live ones only (archived and merged are left out).
CREATE OR REPLACE FUNCTION public.record_names(p_workspace uuid, p_ids uuid[])
RETURNS TABLE (id uuid, type text, object text, name text)
LANGUAGE sql STABLE AS $$
  SELECT o.id, o.type, CASE WHEN o.type = 'record' THEN o.object ELSE o.type END,
    coalesce(nullif(public.record_name_of(o.type, n.name, n.first_name, n.last_name), ''), 'Untitled')
  FROM public.entities o
  LEFT JOIN (
    SELECT c.entity_id,
      max(public.record_unwrap(c.value) #>> '{}') FILTER (WHERE c.property = 'name' AND jsonb_typeof(public.record_unwrap(c.value)) = 'string') AS name,
      max(public.record_unwrap(c.value) #>> '{}') FILTER (WHERE c.property = 'first_name' AND jsonb_typeof(public.record_unwrap(c.value)) = 'string') AS first_name,
      max(public.record_unwrap(c.value) #>> '{}') FILTER (WHERE c.property = 'last_name' AND jsonb_typeof(public.record_unwrap(c.value)) = 'string') AS last_name
    FROM public.claims c
    WHERE c.workspace_id = p_workspace AND c.entity_id = ANY(p_ids) AND c.invalid_at IS NULL
      AND c.property IN ('name', 'first_name', 'last_name')
    GROUP BY c.entity_id
  ) n ON n.entity_id = o.id
  WHERE o.workspace_id = p_workspace AND o.id = ANY(p_ids) AND o.status = 'active';
$$;

-- For each key in p_keys, every record of the object's value, as (record, key id, value) rows.
-- A field or the name is its claim; a link is the names of its live, visible other ends, oldest link first.
CREATE OR REPLACE FUNCTION public.records_keyvalues(p_workspace uuid, p_object text, p_keys jsonb, p_hidden uuid[])
RETURNS TABLE (entity_id uuid, key_id text, v jsonb) LANGUAGE plpgsql STABLE AS $$
DECLARE
  k jsonb;
  v_ids uuid[];
BEGIN
  FOR k IN SELECT DISTINCT ON (public.record_key_id(x)) x FROM jsonb_array_elements(coalesce(p_keys, '[]'::jsonb)) x
           WHERE x->>'kind' IN ('name', 'field', 'link') LOOP
    IF k->>'kind' IN ('name', 'field') THEN
      RETURN QUERY
      SELECT c.entity_id, public.record_key_id(k), public.record_unwrap(c.value)
      FROM public.claims c JOIN public.entities e ON e.id = c.entity_id
      WHERE c.workspace_id = p_workspace AND c.property = CASE WHEN k->>'kind' = 'name' THEN 'name' ELSE k->>'prop' END
        AND c.invalid_at IS NULL
        AND e.workspace_id = p_workspace AND e.type = 'record' AND e.object = p_object;
    ELSE
      IF v_ids IS NULL THEN
        SELECT coalesce(array_agg(e.id), '{}') INTO v_ids FROM public.entities e
        WHERE e.workspace_id = p_workspace AND e.type = 'record' AND e.object = p_object;
      END IF;
      RETURN QUERY
      WITH l AS (
        SELECT r.id AS rid, r.from_entity_id AS mine, r.to_entity_id AS other FROM public.relationships r
        WHERE coalesce(k->>'dir', 'out') <> 'in' AND r.workspace_id = p_workspace AND r.type = k->>'type'
          AND r.valid_to IS NULL AND r.from_entity_id = ANY(v_ids)
        UNION ALL
        SELECT r.id, r.to_entity_id, r.from_entity_id FROM public.relationships r
        WHERE k->>'dir' = 'in' AND r.workspace_id = p_workspace AND r.type = k->>'type'
          AND r.valid_to IS NULL AND r.to_entity_id = ANY(v_ids)
      ),
      n AS (
        SELECT * FROM public.record_names(p_workspace, (SELECT array_agg(DISTINCT other) FROM l))
        WHERE NOT (id = ANY(coalesce(p_hidden, '{}')))
      )
      SELECT l.mine, public.record_key_id(k), jsonb_agg(n.name ORDER BY l.rid) FROM l JOIN n ON n.id = l.other GROUP BY l.mine;
    END IF;
  END LOOP;
END;
$$;

-- The records of one object that pass every filter and the search, each with the values of the keys
-- asked for (p_keys: the filters, sorts or grouping), { key_id: value }.
CREATE OR REPLACE FUNCTION public.records_matching(p_workspace uuid, p_object text, p_filters jsonb, p_q text, p_archived boolean, p_keys jsonb, p_hidden uuid[])
RETURNS TABLE (id uuid, created_at timestamptz, status text, vals jsonb)
LANGUAGE sql STABLE AS $$
  WITH kv AS (
    SELECT k.entity_id, jsonb_object_agg(k.key_id, k.v) AS vals
    FROM public.records_keyvalues(p_workspace, p_object,
      coalesce(p_filters, '[]'::jsonb) || coalesce(p_keys, '[]'::jsonb)
        || CASE WHEN coalesce(p_q, '') <> '' THEN '[{"kind":"name"}]'::jsonb ELSE '[]'::jsonb END, p_hidden) k
    GROUP BY k.entity_id
  )
  SELECT e.id, e.created_at, e.status, coalesce(kv.vals, '{}'::jsonb) || jsonb_build_object('created', e.created_at)
  FROM public.entities e LEFT JOIN kv ON kv.entity_id = e.id
  WHERE e.workspace_id = p_workspace AND e.type = 'record' AND e.object = p_object
    AND (e.status = 'active' OR (coalesce(p_archived, false) AND e.status = 'archived'))
    AND (coalesce(p_q, '') = '' OR strpos(lower(public.record_value_text(kv.vals->'name')), lower(p_q)) > 0)
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_array_elements(coalesce(p_filters, '[]'::jsonb)) f
      WHERE NOT public.record_value_passes(
        CASE WHEN f->>'kind' = 'created' THEN to_jsonb(e.created_at) ELSE kv.vals->public.record_key_id(f) END, f));
$$;

-- ---- The RPCs ----

-- One page of records (p_limit null = all of them), with the total that matched:
-- { total, records: [{ id, name, created_at, archived, values: {key: value}, links: {"out:key": [{id,name,object}]} }] }
-- Default order is oldest first, as the route always answered. Empty values sort last either way.
CREATE OR REPLACE FUNCTION public.records_page(
  p_workspace uuid, p_object text, p_limit integer DEFAULT NULL, p_offset integer DEFAULT 0,
  p_sort jsonb DEFAULT '[]'::jsonb, p_filters jsonb DEFAULT '[]'::jsonb, p_q text DEFAULT NULL,
  p_archived boolean DEFAULT false, p_hidden uuid[] DEFAULT '{}'::uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  s1 jsonb := CASE WHEN jsonb_typeof(p_sort->0) = 'object' THEN p_sort->0 END;
  s2 jsonb := CASE WHEN jsonb_typeof(p_sort->1) = 'object' THEN p_sort->1 END;
  s3 jsonb := CASE WHEN jsonb_typeof(p_sort->2) = 'object' THEN p_sort->2 END;
  d1 boolean := coalesce(p_sort->0->>'dir', 'asc') = 'desc';
  d2 boolean := coalesce(p_sort->1->>'dir', 'asc') = 'desc';
  d3 boolean := coalesce(p_sort->2->>'dir', 'asc') = 'desc';
  i1 text := public.record_key_id(p_sort->0);
  i2 text := public.record_key_id(p_sort->1);
  i3 text := public.record_key_id(p_sort->2);
  v_off integer := greatest(coalesce(p_offset, 0), 0);
  v_total bigint;
  v_ids uuid[];
  v_out jsonb;
BEGIN
  -- Which records, in which order.
  WITH m AS (
    SELECT r.id, r.created_at,
      CASE WHEN s1 IS NULL THEN NULL WHEN s1->>'kind' = 'created' THEN to_jsonb(r.created_at) ELSE r.vals->i1 END AS k1,
      CASE WHEN s2 IS NULL THEN NULL WHEN s2->>'kind' = 'created' THEN to_jsonb(r.created_at) ELSE r.vals->i2 END AS k2,
      CASE WHEN s3 IS NULL THEN NULL WHEN s3->>'kind' = 'created' THEN to_jsonb(r.created_at) ELSE r.vals->i3 END AS k3
    FROM public.records_matching(p_workspace, p_object, p_filters, p_q, p_archived, coalesce(p_sort, '[]'::jsonb), p_hidden) r
  ),
  ks AS (
    SELECT m.id, m.created_at,
      public.record_value_empty(k1) AS e1, public.record_value_num(k1) AS n1, CASE WHEN k1 IS NOT NULL THEN lower(public.record_value_text(k1, ', ')) END AS t1,
      public.record_value_empty(k2) AS e2, public.record_value_num(k2) AS n2, CASE WHEN k2 IS NOT NULL THEN lower(public.record_value_text(k2, ', ')) END AS t2,
      public.record_value_empty(k3) AS e3, public.record_value_num(k3) AS n3, CASE WHEN k3 IS NOT NULL THEN lower(public.record_value_text(k3, ', ')) END AS t3
    FROM m
  ),
  o AS (
    SELECT ks.id, count(*) OVER () AS total, row_number() OVER (ORDER BY
      e1,
      CASE WHEN d1 THEN NULL ELSE n1 IS NULL END ASC, CASE WHEN d1 THEN n1 IS NULL END DESC,
      CASE WHEN d1 THEN NULL ELSE n1 END ASC, CASE WHEN d1 THEN n1 END DESC,
      CASE WHEN d1 THEN NULL ELSE t1 END ASC, CASE WHEN d1 THEN t1 END DESC,
      e2,
      CASE WHEN d2 THEN NULL ELSE n2 IS NULL END ASC, CASE WHEN d2 THEN n2 IS NULL END DESC,
      CASE WHEN d2 THEN NULL ELSE n2 END ASC, CASE WHEN d2 THEN n2 END DESC,
      CASE WHEN d2 THEN NULL ELSE t2 END ASC, CASE WHEN d2 THEN t2 END DESC,
      e3,
      CASE WHEN d3 THEN NULL ELSE n3 IS NULL END ASC, CASE WHEN d3 THEN n3 IS NULL END DESC,
      CASE WHEN d3 THEN NULL ELSE n3 END ASC, CASE WHEN d3 THEN n3 END DESC,
      CASE WHEN d3 THEN NULL ELSE t3 END ASC, CASE WHEN d3 THEN t3 END DESC,
      ks.created_at, ks.id) AS rn
    FROM ks
  )
  SELECT coalesce(max(o.total), 0),
         coalesce(array_agg(o.id ORDER BY o.rn) FILTER (WHERE o.rn > v_off AND (p_limit IS NULL OR o.rn <= v_off + p_limit)), '{}')
    INTO v_total, v_ids
  FROM o;

  -- The page: names, values and links, set-based.
  WITH page AS (
    SELECT u.id, u.n FROM unnest(v_ids) WITH ORDINALITY u(id, n)
  ),
  ents AS (
    SELECT e.id, e.created_at, e.status FROM public.entities e WHERE e.id = ANY(v_ids)
  ),
  vals AS (
    SELECT c.entity_id,
      jsonb_object_agg(substr(c.property, 7), public.record_unwrap(c.value)) FILTER (WHERE c.property LIKE 'field.%') AS fields,
      max(public.record_unwrap(c.value)::text) FILTER (WHERE c.property = 'name') AS name
    FROM public.claims c
    WHERE c.workspace_id = p_workspace AND c.entity_id = ANY(v_ids) AND c.invalid_at IS NULL
      AND (c.property LIKE 'field.%' OR c.property = 'name')
      AND jsonb_typeof(public.record_unwrap(c.value)) IS DISTINCT FROM 'null'
    GROUP BY c.entity_id
  ),
  sides AS (
    SELECT DISTINCT ON (k, mine, other) * FROM (
      SELECT r.id AS rid, r.from_entity_id AS mine, r.to_entity_id AS other, 'out:' || substr(r.type, 6) AS k
      FROM public.relationships r
      WHERE r.workspace_id = p_workspace AND r.from_entity_id = ANY(v_ids) AND r.type LIKE 'link:%' AND r.valid_to IS NULL
      UNION ALL
      SELECT r.id, r.to_entity_id, r.from_entity_id, 'in:' || substr(r.type, 6)
      FROM public.relationships r
      WHERE r.workspace_id = p_workspace AND r.to_entity_id = ANY(v_ids) AND r.type LIKE 'link:%' AND r.valid_to IS NULL
    ) x ORDER BY k, mine, other, rid
  ),
  others AS (
    SELECT * FROM public.record_names(p_workspace, (SELECT array_agg(DISTINCT other) FROM sides))
    WHERE NOT (id = ANY(coalesce(p_hidden, '{}')))
  ),
  link_lists AS (
    SELECT s.mine, s.k, jsonb_agg(jsonb_build_object('id', o.id, 'name', o.name, 'object', o.object) ORDER BY s.rid) AS items
    FROM sides s JOIN others o ON o.id = s.other
    GROUP BY s.mine, s.k
  ),
  links AS (
    SELECT mine, jsonb_object_agg(k, items) AS links FROM link_lists GROUP BY mine
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', p.id,
      'name', coalesce(v.name::jsonb, '""'::jsonb),
      'created_at', e.created_at,
      'archived', e.status = 'archived',
      'values', coalesce(v.fields, '{}'::jsonb),
      'links', coalesce(l.links, '{}'::jsonb)) ORDER BY p.n), '[]'::jsonb)
    INTO v_out
  FROM page p JOIN ents e ON e.id = p.id LEFT JOIN vals v ON v.entity_id = p.id LEFT JOIN links l ON l.mine = p.id;

  RETURN jsonb_build_object('total', v_total, 'records', v_out);
END;
$$;

-- What lookups and rollups read (computedFor in fields.mjs): every live link of these types touching
-- these records, newest first, with each end's type (null when it is archived, merged or hidden) and
-- the claims named in p_props. The API applies computeValue() and the rollup's `where` to the rows, so
-- the rules stay in one place. A rollup over thousands of linked records counts every one.
CREATE OR REPLACE FUNCTION public.records_link_inputs(p_workspace uuid, p_ids uuid[], p_types text[], p_props text[], p_hidden uuid[] DEFAULT '{}'::uuid[])
RETURNS jsonb LANGUAGE sql STABLE SET search_path = public AS $$
  WITH rels AS (
    SELECT r.from_entity_id, r.to_entity_id, r.type, r.valid_from FROM public.relationships r
    WHERE r.workspace_id = p_workspace AND r.type = ANY(p_types) AND r.valid_to IS NULL AND r.from_entity_id = ANY(p_ids)
    UNION
    SELECT r.from_entity_id, r.to_entity_id, r.type, r.valid_from FROM public.relationships r
    WHERE r.workspace_id = p_workspace AND r.type = ANY(p_types) AND r.valid_to IS NULL AND r.to_entity_id = ANY(p_ids)
  ),
  ends AS (
    SELECT array_agg(DISTINCT x.oid) AS ids FROM rels, LATERAL (VALUES (rels.from_entity_id), (rels.to_entity_id)) x(oid)
  ),
  live AS (
    SELECT o.id, o.type FROM public.entities o
    WHERE o.workspace_id = p_workspace AND o.id = ANY((SELECT ids FROM ends)::uuid[]) AND o.status = 'active'
      AND NOT (o.id = ANY(coalesce(p_hidden, '{}')))
  ),
  props AS (
    SELECT c.entity_id, jsonb_object_agg(c.property, public.record_unwrap(c.value)) AS props
    FROM public.claims c
    WHERE c.workspace_id = p_workspace AND c.invalid_at IS NULL AND c.entity_id = ANY((SELECT ids FROM ends)::uuid[])
      AND c.property = ANY(p_props) AND jsonb_typeof(public.record_unwrap(c.value)) IS DISTINCT FROM 'null'
    GROUP BY c.entity_id
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object('from', r.from_entity_id, 'to', r.to_entity_id, 'type', r.type,
      'from_type', lf.type, 'to_type', lt.type, 'from_props', coalesce(pf.props, '{}'::jsonb), 'to_props', coalesce(pt.props, '{}'::jsonb))
    ORDER BY r.valid_from DESC NULLS LAST), '[]'::jsonb)
  FROM rels r
  LEFT JOIN live lf ON lf.id = r.from_entity_id LEFT JOIN live lt ON lt.id = r.to_entity_id
  LEFT JOIN props pf ON pf.entity_id = r.from_entity_id LEFT JOIN props pt ON pt.entity_id = r.to_entity_id;
$$;

-- Totals and charts (GET-1247): the records that pass the filters, grouped, with metrics.
--   p_group   null | {"kind":"field","prop":"field.status"} | {"kind":"name"}
--             | {"kind":"link","type":"link:x","dir":"out"|"in"}
--             | {"kind":"month","key":{"kind":"created"} or {"kind":"field","prop":"field.datum"}}
--   p_metrics [{"fn":"count"} | {"fn":"sum"|"avg"|"min"|"max","prop":"field.x","as":"sum_x"}]
-- Returns [{ group, label, count, <as>: value }], biggest count first. A list value (multi-select)
-- counts once in each of its items' groups; a record with no value is the null group; a record
-- linked to several others counts once under each. Numbers read as the app reads them.
CREATE OR REPLACE FUNCTION public.records_aggregate(
  p_workspace uuid, p_object text, p_group jsonb DEFAULT NULL, p_metrics jsonb DEFAULT '[{"fn":"count"}]'::jsonb,
  p_filters jsonb DEFAULT '[]'::jsonb, p_q text DEFAULT NULL, p_archived boolean DEFAULT false, p_hidden uuid[] DEFAULT '{}'::uuid[])
RETURNS jsonb LANGUAGE plpgsql STABLE SET search_path = public AS $$
DECLARE
  v_kind text := CASE WHEN jsonb_typeof(p_group) = 'object' THEN p_group->>'kind' END;
  v_key jsonb := CASE WHEN p_group->>'kind' = 'month' THEN coalesce(p_group->'key', '{"kind":"created"}'::jsonb)
                      WHEN p_group->>'kind' IN ('field', 'name') THEN p_group END;
  v_ids uuid[];
  v_vals jsonb[];
  v_out jsonb;
BEGIN
  SELECT coalesce(array_agg(r.id), '{}'),
         coalesce(array_agg(CASE WHEN v_key IS NULL THEN NULL WHEN v_key->>'kind' = 'created' THEN to_jsonb(r.created_at)
                                 ELSE r.vals->public.record_key_id(v_key) END), '{}')
    INTO v_ids, v_vals
  FROM public.records_matching(p_workspace, p_object, p_filters, p_q, p_archived,
    CASE WHEN v_key IS NOT NULL AND v_key->>'kind' <> 'created' THEN jsonb_build_array(v_key) ELSE '[]'::jsonb END, p_hidden) r;

  WITH ids AS (
    SELECT u.id, u.v, e.created_at FROM unnest(v_ids, v_vals) u(id, v) JOIN public.entities e ON e.id = u.id
  ),
  link_pairs AS (
    SELECT DISTINCT l.mine, l.other FROM (
      SELECT r.from_entity_id AS mine, r.to_entity_id AS other FROM public.relationships r
      WHERE v_kind = 'link' AND coalesce(p_group->>'dir', 'out') <> 'in' AND r.workspace_id = p_workspace
        AND r.type = p_group->>'type' AND r.valid_to IS NULL AND r.from_entity_id = ANY(v_ids)
      UNION ALL
      SELECT r.to_entity_id, r.from_entity_id FROM public.relationships r
      WHERE v_kind = 'link' AND p_group->>'dir' = 'in' AND r.workspace_id = p_workspace
        AND r.type = p_group->>'type' AND r.valid_to IS NULL AND r.to_entity_id = ANY(v_ids)
    ) l
  ),
  link_names AS (
    SELECT * FROM public.record_names(p_workspace, (SELECT array_agg(DISTINCT other) FROM link_pairs))
    WHERE NOT (id = ANY(coalesce(p_hidden, '{}')))
  ),
  pairs AS (
    SELECT ids.id, NULL::text AS grp, NULL::text AS label FROM ids WHERE v_kind IS NULL
    UNION
    SELECT ids.id, x.grp, x.grp FROM ids
    CROSS JOIN LATERAL (
      SELECT CASE WHEN e = 'true'::jsonb THEN 'true' WHEN e = 'false'::jsonb THEN 'false' ELSE nullif(btrim(e #>> '{}'), '') END AS grp
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(ids.v) = 'array' AND jsonb_array_length(ids.v) > 0 THEN ids.v
                                     WHEN public.record_value_empty(ids.v) THEN '[null]'::jsonb ELSE jsonb_build_array(ids.v) END) e
    ) x
    WHERE v_kind IN ('field', 'name')
    UNION
    SELECT ids.id, to_char(date_trunc('month', CASE WHEN v_key->>'kind' = 'created' THEN ids.created_at ELSE public.record_value_ts(ids.v) END AT TIME ZONE 'UTC'), 'YYYY-MM'), NULL
    FROM ids WHERE v_kind = 'month'
    UNION
    SELECT ids.id, n.id::text, n.name FROM ids
    LEFT JOIN link_pairs lp ON lp.mine = ids.id
    LEFT JOIN link_names n ON n.id = lp.other
    WHERE v_kind = 'link'
  ),
  metrics AS (
    SELECT mt, coalesce(mt->>'as', (mt->>'fn') || '_' || regexp_replace(mt->>'prop', '^field\.', '')) AS name
    FROM jsonb_array_elements(coalesce(p_metrics, '[]'::jsonb)) mt
    WHERE mt->>'fn' IN ('sum', 'avg', 'min', 'max') AND mt->>'prop' IS NOT NULL
  ),
  nums AS (
    SELECT c.entity_id, c.property, public.record_value_num(public.record_unwrap(c.value)) AS n
    FROM public.claims c
    WHERE c.workspace_id = p_workspace AND c.entity_id = ANY(v_ids) AND c.invalid_at IS NULL
      AND c.property IN (SELECT mt->>'prop' FROM metrics)
  ),
  stats AS (
    SELECT p.grp, n.property, sum(n.n) AS s, round(avg(n.n), 2) AS a, min(n.n) AS mn, max(n.n) AS mx
    FROM pairs p JOIN nums n ON n.entity_id = p.id AND n.n IS NOT NULL
    GROUP BY p.grp, n.property
  ),
  groups AS (
    SELECT p.grp, max(p.label) AS label, count(DISTINCT p.id) AS cnt FROM pairs p GROUP BY p.grp
  )
  SELECT coalesce(jsonb_agg(row ORDER BY (row->>'count')::bigint DESC, row->>'group' NULLS LAST), '[]'::jsonb) INTO v_out
  FROM (
    SELECT jsonb_build_object('group', g.grp, 'label', coalesce(g.label, g.grp), 'count', g.cnt)
      || coalesce((SELECT jsonb_object_agg(m.name, CASE m.mt->>'fn'
            WHEN 'sum' THEN to_jsonb(st.s) WHEN 'avg' THEN to_jsonb(st.a) WHEN 'min' THEN to_jsonb(st.mn) WHEN 'max' THEN to_jsonb(st.mx) END)
          FROM metrics m LEFT JOIN stats st ON st.grp IS NOT DISTINCT FROM g.grp AND st.property = m.mt->>'prop'), '{}'::jsonb) AS row
    FROM groups g
  ) t;

  RETURN v_out;
END;
$$;

-- Server-only, like every other RPC the API calls.
DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.record_unwrap(jsonb)', 'public.record_name_of(text, text, text, text)', 'public.record_value_empty(jsonb)',
    'public.record_value_num(jsonb)', 'public.record_value_text(jsonb, text)', 'public.record_value_ts(jsonb)',
    'public.record_value_is(jsonb, jsonb)', 'public.record_value_passes(jsonb, jsonb)', 'public.record_key_id(jsonb)',
    'public.record_names(uuid, uuid[])', 'public.records_keyvalues(uuid, text, jsonb, uuid[])',
    'public.records_matching(uuid, text, jsonb, text, boolean, jsonb, uuid[])',
    'public.records_page(uuid, text, integer, integer, jsonb, jsonb, text, boolean, uuid[])',
    'public.records_link_inputs(uuid, uuid[], text[], text[], uuid[])',
    'public.records_aggregate(uuid, text, jsonb, jsonb, jsonb, text, boolean, uuid[])'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
  END LOOP;
END $$;

COMMIT;
