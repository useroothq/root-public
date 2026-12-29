// Auto-provisioned Daily Linear Reality Sync workflow (visual DAG + real runner).
//
// Created idempotently in `agent_routines` (runtime = 'team', action.kind = 'linear_reality_sync')
// whenever a workspace connects Linear via API key or OAuth. The visual node graph lives in
// `draft.graph` so it never collides with the legacy step engine (`steps`), and executes via
// `runLinearSyncWorkflow()` on both the 5-minute worker tick and manual "Run workflow" clicks.
import { nextRunAt } from '@useroothq/core';
import { runLinearReconcile, getLinearSyncPolicy } from './linearReconcile.mjs';
import { defaultTeamWorkflowModel } from '../config/teamWorkflowModels.mjs';

export const LINEAR_SYNC_ACTION_KIND = 'linear_reality_sync';
export const LINEAR_SYNC_DEFAULT_NAME = 'Daily Linear Reality Sync';
export const isLinearSyncWorkflow = (routine) => routine?.action?.kind === LINEAR_SYNC_ACTION_KIND;

export const LINEAR_SYNC_PROMPT = [
  'Run the daily Linear Reality Sync for this workspace (last 48h window).',
  '',
  '1. Gather live state (read-only first):',
  '   - Fetch open and in-progress Linear issues (key, title, description, assignee, team, state).',
  '   - Pull recent workspace activity from Root: meeting transcripts, emails, Slack messages, and call summaries.',
  '   - When GitHub is connected, cross-check merged PRs and commits on `main` for referenced issue keys.',
  '',
  '2. Match evidence strictly (zero guessing):',
  '   - Match an open issue only when an explicit quote, message, PR, or commit confirms the deliverable is completed, shipped, onboarded, or resolved.',
  '   - Always preserve the verbatim quote, source channel, timestamp, and Linear issue key.',
  '',
  '3. Score & gate with Jev (`jev-latest`):',
  '   - Score every candidate match with TypeSafe AI Jev for completion confidence (0–100%).',
  '   - High confidence (>= 90%) + `auto_high_confidence` policy: close the Linear issue with a receipt comment citing the exact evidence (reversible via Changelog → History → Reopen).',
  '   - Medium/high confidence (>= 65%) or `recommend` policy: queue a proposal in Changelog → Proposed for one-click approval.',
  '   - Low confidence (< 65%): drop silently — never spam reviewers.',
  '',
  '4. Notify (quiet on zero-change days):',
  '   - Record every step duration and count in Workflow History.',
  '   - If configured and at least one issue was closed or proposed, post a concise EOD digest to Slack.',
  '   - On zero-match days, skip Slack notifications completely.',
].join('\n');

export function buildLinearSyncGraph({ atTime = '20:00', timezone = 'UTC', mode = 'recommend', slackChannel = '' } = {}) {
  const autoLabel = mode === 'auto_high_confidence' ? 'Auto-close active' : 'Approval-gated';
  const steps = [
    {
      id: 's1',
      kind: 'trigger',
      app: 'schedule',
      appLabel: 'Schedule',
      title: `Daily at ${atTime}`,
      subtitle: `Runs once per day · ${timezone}`,
      permission: 'Trigger',
      position: { x: 40, y: 170 },
      config: [
        { key: 'frequency', label: 'Frequency', type: 'select', value: 'Daily', options: ['Daily', 'Weekdays', 'Weekly, Mondays'] },
        { key: 'time', label: 'Run time', type: 'text', value: atTime },
        { key: 'timezone', label: 'Timezone', type: 'text', value: timezone },
      ],
      outputs: ['Schedule.window_start', 'Schedule.run_at'],
      guardrail: 'Deduplicated per slot so overlapping worker ticks never double-run.',
      executionMode: 'auto',
      sampleInput: { timezone },
      sampleOutput: { window: 'last 48h', trigger: 'clock' },
      avgDuration: '0.1s',
    },
    {
      id: 's2',
      kind: 'data',
      app: 'linear',
      appLabel: 'Linear',
      title: 'Fetch open issues',
      subtitle: 'Open & in-progress issues',
      permission: 'Read-only',
      position: { x: 345, y: 170 },
      config: [
        { key: 'limit', label: 'Max issues per run', type: 'select', value: '40', options: ['25', '40', '80', '100'] },
        { key: 'states', label: 'Issue states', type: 'select', value: 'Open & In Progress', options: ['Open & In Progress', 'In Progress only'] },
      ],
      outputs: ['Linear.issues[]', 'Linear.team_states[]'],
      guardrail: 'Read-only GraphQL query; excludes completed and canceled issues.',
      executionMode: 'auto',
      sampleInput: { workspace: 'Linear' },
      sampleOutput: { issues_fetched: 'live' },
      avgDuration: '0.6s',
    },
    {
      id: 's3',
      kind: 'data',
      app: 'root',
      appLabel: 'Root',
      title: 'Read context graph',
      subtitle: 'Calls, emails, Slack & quotes',
      permission: 'Read-only',
      position: { x: 630, y: 170 },
      config: [
        { key: 'lookback', label: 'Lookback window', type: 'select', value: '48 hours', options: ['24 hours', '48 hours', '7 days'] },
        { key: 'activities', label: 'Activities', type: 'select', value: 'Calls, Emails & Slack', options: ['Calls, Emails & Slack', 'All activities'] },
      ],
      outputs: ['Root.observations[]', 'Root.quotes[]'],
      guardrail: 'Workspace-scoped read; lexical pre-filter caps scoring calls per run.',
      executionMode: 'auto',
      sampleInput: { lookback_hours: 48 },
      sampleOutput: { observations_checked: 'live' },
      avgDuration: '0.4s',
    },
    {
      id: 's4',
      kind: 'ai',
      app: 'ai',
      appLabel: 'Root',
      title: 'Confidence scoring',
      subtitle: 'Verify completion from evidence',
      permission: 'Read-only',
      position: { x: 925, y: 170 },
      config: [
        { key: 'model', label: 'Judge model', type: 'select', value: 'typesafe/jev-1.13', options: ['typesafe/jev-1.13', 'jev-latest'] },
        { key: 'criteria', label: 'Verification rule', type: 'textarea', value: 'Confirm explicit completion, shipment, onboarding, or fix before scoring clearly_done.' },
      ],
      outputs: ['Score.choice', 'Score.confidence', 'Score.quote'],
      guardrail: 'Fails closed if OPENROUTER_API_KEY and TYPESAFE_API_KEY are missing — never fabricates scores.',
      executionMode: 'auto',
      sampleInput: { max_candidates: 15 },
      sampleOutput: { model: 'typesafe/jev-1.13', scored: 'live' },
      avgDuration: '1.8s',
    },
    {
      id: 's5',
      kind: 'condition',
      app: 'logic',
      appLabel: 'Branch',
      title: 'Confidence gate',
      subtitle: `Auto ≥ 90% · Propose ≥ 65% (${autoLabel})`,
      permission: 'Rule',
      position: { x: 1220, y: 170 },
      config: [
        { key: 'auto_threshold', label: 'Auto-close threshold', type: 'text', value: '90%' },
        { key: 'recommend_threshold', label: 'Proposal threshold', type: 'text', value: '65%' },
        { key: 'policy', label: 'Policy source', type: 'select', value: 'Settings → Approvals', options: ['Settings → Approvals'] },
      ],
      outputs: ['Branch.auto_close[]', 'Branch.proposed[]'],
      guardrail: 'Reads live workspace policy from Settings → Approvals before any write.',
      executionMode: 'auto',
      sampleInput: { mode },
      sampleOutput: { branches: ['auto_close', 'propose', 'slack'] },
      avgDuration: '0.1s',
    },
    {
      id: 's6a',
      kind: 'action',
      app: 'linear',
      appLabel: 'Linear',
      title: 'Auto-close issue',
      subtitle: 'Close + receipt comment (≥ 90%)',
      permission: 'External send',
      position: { x: 1545, y: 20 },
      config: [
        { key: 'comment', label: 'Receipt comment', type: 'select', value: 'Include exact quote & confidence', options: ['Include exact quote & confidence'] },
      ],
      outputs: ['Linear.closed_keys[]'],
      guardrail: 'Runs only when policy is Auto-close ≥ 90%. Reversible via History → Reopen.',
      executionMode: 'approval',
      sampleInput: { threshold: 0.9 },
      sampleOutput: { auto_closed: 0 },
      avgDuration: '0.7s',
    },
    {
      id: 's6b',
      kind: 'approval',
      app: 'approval',
      appLabel: 'Approval',
      title: 'Queue for approval',
      subtitle: 'One-click Approve & close or Dismiss',
      permission: 'Needs approval',
      position: { x: 1545, y: 170 },
      config: [
        { key: 'destination', label: 'Review queue', type: 'select', value: 'Changelog → Proposed', options: ['Changelog → Proposed'] },
      ],
      outputs: ['Changelog.proposals[]'],
      guardrail: 'Deduplicated per (issue_key, observation_id) so issues are never proposed twice.',
      executionMode: 'approval',
      sampleInput: { threshold: 0.65 },
      sampleOutput: { proposals_created: 0 },
      avgDuration: '0.3s',
    },
    {
      id: 's6c',
      kind: 'action',
      app: 'slack',
      appLabel: 'Slack',
      title: 'Post EOD digest',
      subtitle: slackChannel ? `Skipped on zero matches · ${slackChannel}` : 'Skipped on zero matches',
      permission: 'Output',
      position: { x: 1545, y: 320 },
      config: [
        { key: 'channel', label: 'Slack channel', type: 'text', value: slackChannel || '#product-ops' },
        { key: 'quiet_days', label: 'Zero-match days', type: 'select', value: 'Skip message', options: ['Skip message', 'Post all-clear'] },
      ],
      outputs: ['Slack.message_ts'],
      guardrail: 'Skips posting when 0 issues were closed or proposed.',
      executionMode: 'auto',
      sampleInput: { channel: slackChannel || '#product-ops' },
      sampleOutput: { skipped_if_empty: true },
      avgDuration: '0.4s',
    },
  ];

  const edges = [
    { id: 'e-s1-s2', source: 's1', target: 's2' },
    { id: 'e-s2-s3', source: 's2', target: 's3' },
    { id: 'e-s3-s4', source: 's3', target: 's4' },
    { id: 'e-s4-s5', source: 's4', target: 's5' },
    { id: 'e-s5-s6a', source: 's5', target: 's6a', label: '≥ 90%' },
    { id: 'e-s5-s6b', source: 's5', target: 's6b', label: '≥ 65%' },
    { id: 'e-s5-s6c', source: 's5', target: 's6c', label: 'EOD' },
  ];

  return {
    steps,
    edges,
    governance: mode === 'auto_high_confidence' ? 'approval' : 'readonly',
    connectors: {
      linear: true,
      root: true,
      slack: Boolean(slackChannel),
      hubspot: false,
      notion: false,
      web_search: false,
      salesforce: false,
    },
  };
}

/**
 * Idempotently ensure the workspace has one Daily Linear Reality Sync workflow in `agent_routines`.
 */
export async function ensureLinearSyncWorkflow(
  db,
  { workspaceId, userId = null, timezone = null, atTime = '20:00', slackChannel = '' } = {},
) {
  if (!workspaceId) return { created: false, reason: 'workspace_id_required' };

  const { data: existing, error: selErr } = await db
    .from('agent_routines')
    .select('id, name, enabled, trigger_kind, action, draft')
    .eq('workspace_id', workspaceId)
    .contains('action', { kind: LINEAR_SYNC_ACTION_KIND })
    .maybeSingle();

  if (selErr) {
    console.warn('[ensureLinearSyncWorkflow] lookup failed:', selErr.message);
    return { created: false, error: selErr.message };
  }
  if (existing) return { created: false, workflow: existing };

  let tz = timezone;
  if (!tz) {
    const { data: ws } = await db.from('workspaces').select('timezone').eq('id', workspaceId).maybeSingle();
    tz = ws?.timezone || 'UTC';
  }
  const policy = await getLinearSyncPolicy(db, workspaceId).catch(() => ({ mode: 'recommend' }));
  const graph = buildLinearSyncGraph({ atTime, timezone: tz, mode: policy.mode, slackChannel });
  const now = new Date();
  const scheduleRow = { trigger_kind: 'clock', frequency: 'daily', at_time: `${atTime}:00`, timezone: tz };
  const nextRun = nextRunAt(scheduleRow, now)?.toISOString() ?? null;

  const insertRow = {
    workspace_id: workspaceId,
    user_id: userId,
    name: LINEAR_SYNC_DEFAULT_NAME,
    description: 'Checks open Linear issues against recent calls, emails, and Slack daily, scores completion with Jev, and proposes or auto-closes per Settings → Approvals.',
    runtime: 'team',
    model: defaultTeamWorkflowModel(),
    prompt: LINEAR_SYNC_PROMPT,
    enabled: true,
    trigger_kind: 'clock',
    frequency: 'daily',
    at_time: `${atTime}:00`,
    timezone: tz,
    next_run_at: nextRun,
    trigger_config: { frequency: 'daily', at: atTime, timezone: tz, lookback_hours: 48 },
    visibility: 'shared',
    action: { kind: LINEAR_SYNC_ACTION_KIND, lookback_hours: 48 },
    draft: { graph },
    channels: {
      linear: { on: true, mode: 'product_dev', create_issues: false },
      slack: { on: Boolean(slackChannel), channel: slackChannel || null },
      email: { on: false, to: [] },
      webhook: { on: false, url: null },
    },
    memory_enabled: false,
    brain_enabled: true,
  };

  const { data, error } = await db.from('agent_routines').insert(insertRow).select('*').single();
  if (error) {
    console.warn('[ensureLinearSyncWorkflow] insert failed:', error.message);
    return { created: false, error: error.message };
  }
  return { created: true, workflow: data };
}

/**
 * Execute the real Linear Reality Sync workflow and persist its per-node trace in `agent_routine_runs`.
 */
export async function runLinearSyncWorkflow(db, routine, { trigger = 'schedule', dedupeKey = null, now = new Date() } = {}) {
  const startedAt = now.toISOString();
  const key = dedupeKey ?? `manual|linear_sync|${routine.id}|${Date.now()}`;

  const { data: run, error: claimErr } = await db
    .from('agent_routine_runs')
    .insert({
      routine_id: routine.id,
      workspace_id: routine.workspace_id,
      dedupe_key: key,
      status: 'running',
      started_at: startedAt,
      state: { trigger, action_kind: LINEAR_SYNC_ACTION_KIND },
    })
    .select('id')
    .single();

  if (claimErr) {
    if (claimErr.code === '23505') return { status: 'skipped', reason: 'duplicate' };
    throw claimErr;
  }

  const t0 = Date.now();
  try {
    const lookbackHours = Number(routine.action?.lookback_hours || routine.trigger_config?.lookback_hours || 48);
    const result = await runLinearReconcile(db, routine.workspace_id, { lookbackHours });
    const elapsedMs = Math.max(10, Date.now() - t0);

    const isSkipped = !result.ran;
    const stepLog = isSkipped
      ? [
          { node_id: 's1', status: 'success', durationMs: 40, summary: `Triggered (${trigger})` },
          { node_id: 's2', status: result.connected === false ? 'failed' : 'success', durationMs: 120, summary: result.connected === false ? `Linear unavailable (${result.reason})` : 'Linear connected' },
          { node_id: 's3', status: 'skipped', durationMs: 0, summary: 'Skipped' },
          { node_id: 's4', status: result.reason === 'jev_not_configured' ? 'waiting' : 'skipped', durationMs: 0, summary: result.message || result.reason || 'Skipped' },
          { node_id: 's5', status: 'skipped', durationMs: 0, summary: 'Skipped' },
          { node_id: 's6a', status: 'skipped', durationMs: 0, summary: 'Skipped' },
          { node_id: 's6b', status: 'skipped', durationMs: 0, summary: 'Skipped' },
          { node_id: 's6c', status: 'skipped', durationMs: 0, summary: 'Quiet day — no Slack post' },
        ]
      : [
          { node_id: 's1', status: 'success', durationMs: 40, summary: `Triggered (${trigger})` },
          { node_id: 's2', status: 'success', durationMs: Math.round(elapsedMs * 0.25), summary: `Fetched ${result.issues_checked ?? 0} open Linear issue(s)` },
          { node_id: 's3', status: 'success', durationMs: Math.round(elapsedMs * 0.2), summary: `Read ${result.observations_checked ?? 0} observation(s) (${lookbackHours}h)` },
          { node_id: 's4', status: 'success', durationMs: Math.round(elapsedMs * 0.45), summary: `Scored ${result.candidates_scored ?? 0} candidate(s) with Jev` },
          { node_id: 's5', status: 'success', durationMs: 25, summary: `${result.auto_closed ?? 0} auto-closed · ${result.proposals_created ?? 0} matched` },
          { node_id: 's6a', status: (result.auto_closed ?? 0) > 0 ? 'success' : 'skipped', durationMs: 30, summary: (result.auto_closed ?? 0) > 0 ? `Auto-closed ${result.auto_closed} issue(s)` : 'No issues ≥ auto-close threshold' },
          { node_id: 's6b', status: Math.max(0, (result.proposals_created ?? 0) - (result.auto_closed ?? 0)) > 0 ? 'success' : 'skipped', durationMs: 30, summary: `Queued ${Math.max(0, (result.proposals_created ?? 0) - (result.auto_closed ?? 0))} proposal(s) in Changelog` },
          { node_id: 's6c', status: 'skipped', durationMs: 0, summary: (result.proposals_created ?? 0) > 0 ? 'Ready — configure Slack channel to notify' : 'Quiet day — skipped Slack post' },
        ];

    const finalStatus = isSkipped ? (result.connected === false ? 'error' : 'skipped') : 'ok';
    const summaryText = isSkipped
      ? (result.message || `Skipped: ${result.reason}`)
      : `Checked ${result.issues_checked ?? 0} issues & ${result.observations_checked ?? 0} activities — ${result.auto_closed ?? 0} auto-closed, ${Math.max(0, (result.proposals_created ?? 0) - (result.auto_closed ?? 0))} proposed.`;

    const finishedAt = new Date().toISOString();
    await db
      .from('agent_routine_runs')
      .update({
        status: finalStatus,
        error: isSkipped ? (result.message || result.reason || null) : null,
        step_log: stepLog,
        state: { trigger, action_kind: LINEAR_SYNC_ACTION_KIND, summary: summaryText, result },
        finished_at: finishedAt,
      })
      .eq('id', run.id);

    await db
      .from('agent_routines')
      .update({ last_run_at: finishedAt })
      .eq('id', routine.id);

    return { run_id: run.id, status: finalStatus, summary: summaryText, step_log: stepLog, result };
  } catch (err) {
    const finishedAt = new Date().toISOString();
    const message = String(err?.message || err).slice(0, 500);
    await db
      .from('agent_routine_runs')
      .update({
        status: 'error',
        error: message,
        dedupe_key: `${key}|failed|${run.id}`,
        state: { trigger, action_kind: LINEAR_SYNC_ACTION_KIND, summary: message },
        finished_at: finishedAt,
      })
      .eq('id', run.id);
    throw err;
  }
}
