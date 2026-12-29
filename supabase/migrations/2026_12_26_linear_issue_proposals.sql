-- Linear Reality Sync proposals & workspace policy (Jev confidence-gated close/create recommendations)

CREATE TABLE IF NOT EXISTS linear_sync_policies (
  workspace_id uuid PRIMARY KEY REFERENCES workspaces(id) ON DELETE CASCADE,
  mode text NOT NULL DEFAULT 'recommend'
    CHECK (mode IN ('off', 'recommend', 'auto_high_confidence')),
  auto_close_threshold numeric(4, 3) NOT NULL DEFAULT 0.900
    CHECK (auto_close_threshold >= 0.500 AND auto_close_threshold <= 1.000),
  recommend_threshold numeric(4, 3) NOT NULL DEFAULT 0.650
    CHECK (recommend_threshold >= 0.100 AND recommend_threshold <= 1.000),
  updated_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE linear_sync_policies ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS linear_sync_policies_member_read ON linear_sync_policies;
CREATE POLICY linear_sync_policies_member_read ON linear_sync_policies
  FOR SELECT USING (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  );

CREATE TABLE IF NOT EXISTS linear_issue_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  workspace_id uuid NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  action text NOT NULL CHECK (action IN ('close', 'create')),
  issue_id text,
  issue_key text NOT NULL,
  issue_title text NOT NULL,
  issue_url text,
  team_id text,
  previous_state_id text,
  observation_id uuid REFERENCES observations(id) ON DELETE SET NULL,
  entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
  source text,
  quote text,
  occurred_at timestamptz,
  confidence numeric(4, 3),
  model text,
  reason text,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'auto_closed', 'dismissed', 'reopened')),
  decided_by uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (workspace_id, issue_key, observation_id)
);

CREATE INDEX IF NOT EXISTS linear_issue_proposals_ws_status_idx
  ON linear_issue_proposals (workspace_id, status, created_at DESC);

ALTER TABLE linear_issue_proposals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS linear_issue_proposals_member_read ON linear_issue_proposals;
CREATE POLICY linear_issue_proposals_member_read ON linear_issue_proposals
  FOR SELECT USING (
    workspace_id IN (
      SELECT workspace_id FROM workspace_members WHERE user_id = auth.uid()
    )
  );
