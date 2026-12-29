-- Voice of Customer themes, verified customer evidence, and Root Activity classifications
-- (including first-class Internal call vs external Sales/Discovery/Support routing).

CREATE TABLE IF NOT EXISTS voice_themes (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id        uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  slug                text NOT NULL,
  title               text NOT NULL,
  category            text NOT NULL DEFAULT 'feedback',
  status              text NOT NULL DEFAULT 'Open',
  priority            text NOT NULL DEFAULT 'Medium',
  assignee            text,
  brain_file          text,
  summary             text NOT NULL DEFAULT '',
  recommendations     jsonb NOT NULL DEFAULT '[]'::jsonb,
  linear_issue        jsonb,
  category_tags       jsonb NOT NULL DEFAULT '[]'::jsonb,
  topic_tags          jsonb NOT NULL DEFAULT '[]'::jsonb,
  reactions           jsonb NOT NULL DEFAULT '[]'::jsonb,
  comments            jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence_count      integer NOT NULL DEFAULT 0,
  sum_arr             numeric NOT NULL DEFAULT 0,
  last_synthesized_at timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, slug)
);

CREATE INDEX IF NOT EXISTS idx_voice_themes_ws_arr
  ON voice_themes (workspace_id, sum_arr DESC, updated_at DESC);

CREATE TABLE IF NOT EXISTS voice_evidence (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id      uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  theme_id          uuid REFERENCES voice_themes(id) ON DELETE SET NULL,
  observation_id    uuid REFERENCES observations(id) ON DELETE SET NULL,
  entity_id         uuid REFERENCES entities(id) ON DELETE SET NULL,
  contact_entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
  activity_tag      text NOT NULL DEFAULT 'Sales call',
  is_internal       boolean NOT NULL DEFAULT false,
  title             text NOT NULL,
  quote             text NOT NULL,
  source            text NOT NULL DEFAULT 'gong',
  source_label      text NOT NULL DEFAULT 'Sales Call',
  sentiment         text NOT NULL DEFAULT 'neutral',
  severity          text,
  category_tag      text NOT NULL DEFAULT 'Feedback',
  client_tags       jsonb NOT NULL DEFAULT '[]'::jsonb,
  contact_name      text,
  contact_email     text,
  contact_role      text,
  company_name      text,
  industry          text,
  company_size      text,
  arr               numeric NOT NULL DEFAULT 0,
  mrr               numeric NOT NULL DEFAULT 0,
  stage             text,
  plan              text,
  region            text,
  occurred_at       timestamptz NOT NULL DEFAULT now(),
  created_at        timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, observation_id)
);

CREATE INDEX IF NOT EXISTS idx_voice_evidence_ws_theme
  ON voice_evidence (workspace_id, theme_id, occurred_at DESC);

-- Classifies every ingested activity at entry (Internal call vs Sales call / Discovery / Support / etc.)
-- so downstream pipelines route internal meetings separately from external buyer intelligence.
CREATE TABLE IF NOT EXISTS activity_classifications (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id   uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  observation_id uuid NOT NULL REFERENCES observations(id) ON DELETE CASCADE,
  activity_tag   text NOT NULL DEFAULT 'Sales call',
  is_internal    boolean NOT NULL DEFAULT false,
  confidence     real NOT NULL DEFAULT 0.9,
  classified_by  text NOT NULL DEFAULT 'rules',
  routing_action text NOT NULL DEFAULT 'voice_and_crm',
  metadata       jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, observation_id)
);

CREATE INDEX IF NOT EXISTS idx_activity_classifications_ws_tag
  ON activity_classifications (workspace_id, activity_tag, updated_at DESC);

-- Row Level Security (service_role backend enforces member-level visibility via requestBook)
ALTER TABLE voice_themes ENABLE ROW LEVEL SECURITY;
ALTER TABLE voice_evidence ENABLE ROW LEVEL SECURITY;
ALTER TABLE activity_classifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS voice_themes_service_all ON voice_themes;
CREATE POLICY voice_themes_service_all ON voice_themes
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS voice_evidence_service_all ON voice_evidence;
CREATE POLICY voice_evidence_service_all ON voice_evidence
  FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS activity_classifications_service_all ON activity_classifications;
CREATE POLICY activity_classifications_service_all ON activity_classifications
  FOR ALL TO service_role USING (true) WITH CHECK (true);
