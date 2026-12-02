-- The memory layer, slice 1 (GET-1152): every time a person or company comes up in a source, with
-- the words, why it came up, where in the source, and who it resolved to.
--
-- memory_mentions  one row per mention. Stored even when it resolves to nobody (tier 'unresolved')
--                  and even when it is a joke or a hypothetical (stored for audit, never linked:
--                  resolved_entity_id stays null). No stub record is ever created for a name.
-- entity_aliases   the spoken forms a record goes by, with a compare shape and a sound-alike key
--                  computed in code (packages/core/src/memory/names.ts), optionally valid only
--                  while another record is in the conversation ("Tia" means Thea only on Harborline
--                  calls). Every confirmation writes one. An alias pointing at someone's personal
--                  record never links for anyone else: resolution drops records hidden from the
--                  source's owner before it links (resolve.ts, verify 'private_record').
--
-- Personal is private (GET-1143): a mention is 'personal' by default and is read only by its owner
-- (the seat whose source it came from), whatever the reader's role. Reads go through
-- packages/core/src/memory/store.ts with the service role; RLS is on with no policies, like the other
-- server-only tables.
--
-- Re-runnable.

CREATE TABLE IF NOT EXISTS public.memory_mentions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  owner_user_id uuid,
  source_kind text NOT NULL CHECK (source_kind IN ('meeting', 'document', 'activity')),
  -- A call's `source://<system>/<id>`, a document id, or an activity id.
  source_id text NOT NULL,
  -- The stored document the mention was read from, when there is one (an internal call's summary).
  document_id uuid,
  channel text NOT NULL DEFAULT 'call' CHECK (channel IN ('call', 'email', 'dm', 'slack', 'agent')),
  source_title text,
  spoken_name text NOT NULL,
  mention_kind text NOT NULL CHECK (mention_kind IN ('person', 'company')),
  quote text,
  why text,
  share text NOT NULL DEFAULT 'main' CHECK (share IN ('main', 'aside')),
  speaker text,
  speaker_uncertain boolean NOT NULL DEFAULT false,
  -- 1-based lines of the source text the quote sits on (a transcript's `Name: text` lines).
  line_start integer,
  line_end integer,
  said_at timestamptz,
  happened_at timestamptz,
  standing text NOT NULL DEFAULT 'first_hand'
    CHECK (standing IN ('first_hand', 'hearsay', 'guess', 'plan', 'joke', 'hypothetical', 'relayed', 'agenda')),
  visibility text NOT NULL DEFAULT 'personal' CHECK (visibility IN ('personal', 'shared')),
  sensitive boolean NOT NULL DEFAULT false,
  resolved_entity_id uuid REFERENCES public.entities(id) ON DELETE SET NULL,
  tier text NOT NULL DEFAULT 'unresolved' CHECK (tier IN ('linked', 'probably', 'unresolved')),
  method text NOT NULL DEFAULT 'none' CHECK (method IN ('identifier', 'alias', 'judge', 'confirmed', 'none', 'not_linkable')),
  evidence text,
  confidence real,
  created_at timestamptz NOT NULL DEFAULT now(),
  -- A joke or a hypothetical is never linked; neither is an unresolved mention.
  CONSTRAINT memory_mentions_unlinkable CHECK (
    (standing NOT IN ('joke', 'hypothetical', 'agenda') AND tier <> 'unresolved') OR resolved_entity_id IS NULL),
  CONSTRAINT memory_mentions_lines CHECK (line_start IS NULL OR (line_start >= 1 AND line_end >= line_start))
);

CREATE INDEX IF NOT EXISTS memory_mentions_entity_idx
  ON public.memory_mentions (workspace_id, resolved_entity_id, said_at DESC) WHERE resolved_entity_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS memory_mentions_tier_idx ON public.memory_mentions (workspace_id, tier);
CREATE INDEX IF NOT EXISTS memory_mentions_source_idx ON public.memory_mentions (workspace_id, source_kind, source_id);

ALTER TABLE public.memory_mentions ENABLE ROW LEVEL SECURITY;

CREATE TABLE IF NOT EXISTS public.entity_aliases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES public.workspaces(id) ON DELETE CASCADE,
  entity_id uuid NOT NULL REFERENCES public.entities(id) ON DELETE CASCADE,
  entity_kind text CHECK (entity_kind IN ('person', 'company')),
  spoken text NOT NULL,
  normalized text NOT NULL,
  sound_key text NOT NULL DEFAULT '',
  scope_entity_id uuid REFERENCES public.entities(id) ON DELETE CASCADE,
  -- One key for "no scope", so the unique index treats two unscoped aliases as the same row.
  scope_key uuid GENERATED ALWAYS AS (COALESCE(scope_entity_id, '00000000-0000-0000-0000-000000000000'::uuid)) STORED,
  source text NOT NULL DEFAULT 'derived' CHECK (source IN ('confirmed', 'derived')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS entity_aliases_unique
  ON public.entity_aliases (workspace_id, entity_id, normalized, scope_key);
CREATE INDEX IF NOT EXISTS entity_aliases_normalized_idx ON public.entity_aliases (workspace_id, normalized);
CREATE INDEX IF NOT EXISTS entity_aliases_sound_idx ON public.entity_aliases (workspace_id, sound_key);

ALTER TABLE public.entity_aliases ENABLE ROW LEVEL SECURITY;
