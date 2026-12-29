// Linear Reality Sync: compares open Linear issues against recent Slack, email, and call observations,
// scores each candidate match with Jev (TypeSafe AI calibrated choice model), and either recommends
// closing/updating in Changelog → Proposed or auto-closes above the workspace's confidence threshold.
import { jev, jevConfig, JEV_MODEL } from '@useroothq/core';
import { getLinearClient } from '../providers/linear.mjs';

export const LINEAR_SYNC_MODES = ['off', 'recommend', 'auto_high_confidence'];

export const DEFAULT_LINEAR_SYNC_POLICY = Object.freeze({
  mode: 'recommend',
  auto_close_threshold: 0.9,
  recommend_threshold: 0.65,
});

const Q_OPEN_ISSUES = `query RootOpenIssues($first: Int!) {
  issues(
    first: $first
    filter: { state: { type: { nin: ["completed", "canceled"] } } }
    orderBy: updatedAt
  ) {
    nodes {
      id
      identifier
      title
      description
      url
      updatedAt
      state { id name type }
      team {
        id
        key
        name
        states {
          nodes { id name type }
        }
      }
      assignee { name email }
    }
  }
}`;

const M_UPDATE_ISSUE_STATE = `mutation RootUpdateIssueState($id: String!, $stateId: String!) {
  issueUpdate(id: $id, input: { stateId: $stateId }) {
    success
    issue { id identifier state { id name type } url }
  }
}`;

const M_CREATE_COMMENT = `mutation RootLinearComment($issueId: String!, $body: String!) {
  commentCreate(input: { issueId: $issueId, body: $body }) {
    success
  }
}`;

export async function getLinearSyncPolicy(db, workspaceId) {
  const { data, error } = await db
    .from('linear_sync_policies')
    .select('workspace_id, mode, auto_close_threshold, recommend_threshold, updated_at')
    .eq('workspace_id', workspaceId)
    .maybeSingle();

  if (error) {
    if (error.code === '42P01' || /does not exist/i.test(error.message || '')) {
      return { ...DEFAULT_LINEAR_SYNC_POLICY, workspace_id: workspaceId, table_ready: false };
    }
    throw error;
  }

  if (!data) {
    return { ...DEFAULT_LINEAR_SYNC_POLICY, workspace_id: workspaceId, table_ready: true };
  }

  return {
    workspace_id: workspaceId,
    mode: LINEAR_SYNC_MODES.includes(data.mode) ? data.mode : DEFAULT_LINEAR_SYNC_POLICY.mode,
    auto_close_threshold: Number(data.auto_close_threshold ?? DEFAULT_LINEAR_SYNC_POLICY.auto_close_threshold),
    recommend_threshold: Number(data.recommend_threshold ?? DEFAULT_LINEAR_SYNC_POLICY.recommend_threshold),
    updated_at: data.updated_at ?? null,
    table_ready: true,
  };
}

export async function setLinearSyncPolicy(db, workspaceId, patch, userId) {
  const current = await getLinearSyncPolicy(db, workspaceId);
  const mode = patch?.mode && LINEAR_SYNC_MODES.includes(patch.mode) ? patch.mode : current.mode;
  const autoRaw = Number(patch?.auto_close_threshold ?? current.auto_close_threshold);
  const recRaw = Number(patch?.recommend_threshold ?? current.recommend_threshold);
  const auto_close_threshold = Number.isFinite(autoRaw) ? Math.min(1, Math.max(0.5, autoRaw)) : 0.9;
  const recommend_threshold = Number.isFinite(recRaw) ? Math.min(auto_close_threshold, Math.max(0.1, recRaw)) : 0.65;

  const { data, error } = await db
    .from('linear_sync_policies')
    .upsert(
      {
        workspace_id: workspaceId,
        mode,
        auto_close_threshold,
        recommend_threshold,
        updated_by: userId ?? null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'workspace_id' },
    )
    .select('workspace_id, mode, auto_close_threshold, recommend_threshold, updated_at')
    .single();

  if (error) throw error;
  return {
    workspace_id: data.workspace_id,
    mode: data.mode,
    auto_close_threshold: Number(data.auto_close_threshold),
    recommend_threshold: Number(data.recommend_threshold),
    updated_at: data.updated_at,
    table_ready: true,
  };
}

export async function checkLinearStatus(db, workspaceId) {
  try {
    const client = await getLinearClient(db, workspaceId);
    return { connected: true, default_team_id: client.defaultTeamId, teams: client.teams ?? [] };
  } catch (err) {
    if (err?.code === 'linear_not_connected' || err?.code === 'linear_reconnect_required' || err?.code === 'provider_not_configured') {
      return { connected: false, reason: err.code };
    }
    return { connected: false, reason: err?.code || 'linear_unavailable' };
  }
}

export async function fetchOpenLinearIssues(client, limit = 50) {
  const res = await client.gql(Q_OPEN_ISSUES, { first: Math.min(100, Math.max(1, limit)) });
  return res?.issues?.nodes ?? [];
}

function completedStateIdFor(issue) {
  const states = issue?.team?.states?.nodes ?? [];
  const done = states.find((s) => s.type === 'completed');
  return done?.id ?? null;
}

export async function closeLinearIssue(client, { issueId, teamId, note }) {
  // Fetch the issue's team completed state if not supplied.
  let targetStateId = null;
  if (teamId) {
    const teamRes = await client.gql(
      `query TeamStates($id: String!) { team(id: $id) { states { nodes { id type name } } } }`,
      { id: teamId },
    );
    const states = teamRes?.team?.states?.nodes ?? [];
    targetStateId = states.find((s) => s.type === 'completed')?.id ?? null;
  }
  if (!targetStateId) {
    const issueRes = await client.gql(
      `query IssueState($id: String!) { issue(id: $id) { id state { id } team { states { nodes { id type } } } } }`,
      { id: issueId },
    );
    targetStateId = issueRes?.issue?.team?.states?.nodes?.find((s) => s.type === 'completed')?.id ?? null;
  }
  if (!targetStateId) throw Object.assign(new Error('Could not find Completed state in Linear team.'), { code: 'linear_no_done_state' });

  await client.gql(M_UPDATE_ISSUE_STATE, { id: issueId, stateId: targetStateId });
  if (note) {
    await client.gql(M_CREATE_COMMENT, { issueId, body: note }).catch(() => null);
  }
  return { closed: true, stateId: targetStateId };
}

export async function reopenLinearIssue(client, { issueId, previousStateId, teamId }) {
  let stateId = previousStateId || null;
  if (!stateId && teamId) {
    const teamRes = await client.gql(
      `query TeamStates($id: String!) { team(id: $id) { states { nodes { id type } } } }`,
      { id: teamId },
    );
    const states = teamRes?.team?.states?.nodes ?? [];
    stateId = states.find((s) => s.type === 'started')?.id ?? states.find((s) => s.type === 'unstarted')?.id ?? null;
  }
  if (!stateId) throw Object.assign(new Error('Could not find open state in Linear team.'), { code: 'linear_no_open_state' });
  await client.gql(M_UPDATE_ISSUE_STATE, { id: issueId, stateId });
  return { reopened: true, stateId };
}

function observationTextOf(obs) {
  const v = obs?.value && typeof obs.value === 'object' ? obs.value : {};
  const r = obs?.raw && typeof obs.raw === 'object' ? obs.raw : {};
  return String(v.summary || v.description || r.text || r.body || r.subject || '').replace(/\s+/g, ' ').trim();
}

function lexicalOverlap(issue, text) {
  const stop = new Set(['the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'about', 'issue', 'linear', 'please', 'team', 'make', 'need', 'done']);
  const tokens = `${issue.identifier} ${issue.title}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  const hay = text.toLowerCase();
  if (hay.includes(issue.identifier.toLowerCase())) return 10;
  let hits = 0;
  for (const tok of new Set(tokens)) {
    if (hay.includes(tok)) hits += 1;
  }
  return hits;
}

export async function scoreCandidateWithJev(issue, obsText, obsMeta, { key, provider = null, model = null, fetchImpl = globalThis.fetch } = {}) {
  const state = {
    linear_issue: {
      key: issue.identifier,
      title: issue.title,
      description: String(issue.description || '').slice(0, 400),
      status: issue.state?.name || 'Open',
      team: issue.team?.name || null,
      assignee: issue.assignee?.name || null,
    },
    observation: {
      source: obsMeta.source || 'message',
      occurred_at: obsMeta.occurred_at || null,
      text: obsText.slice(0, 1200),
    },
  };

  const questions = {
    resolution: {
      type: 'choice',
      instructions:
        'Does the observation clearly confirm that the work described in the open Linear issue has already been completed or delivered?',
      criteria: {
        clearly_done: 'The message explicitly confirms the issue or deliverable is finished, onboarded, shipped, fixed, or sent to the recipient.',
        partial_progress: 'The message mentions progress or discussion on the issue, but does not confirm it is finished.',
        unrelated: 'The message is about something else or ambiguous; do not close the issue.',
      },
    },
  };

  const result = await jev({ state, questions, model: model ?? undefined }, { key, provider, fetch: fetchImpl });
  const ans = result?.answers?.resolution;
  const choice = ans?.choice || 'unrelated';
  const confidence = Number(ans?.confidence ?? ans?.probabilities?.[choice] ?? 0);
  return {
    choice,
    confidence: Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0,
    model: result?.model || model || JEV_MODEL,
    cost_usd: result?.cost_usd || 0,
  };
}

/**
 * Run an on-demand or EOD Linear Reality Sync pass for a workspace.
 * Never fabricates scores: if Linear isn't connected or TYPESAFE_API_KEY isn't set, returns explicit status.
 */
export async function runLinearReconcile(db, workspaceId, { env = process.env, lookbackHours = 48 } = {}) {
  const policy = await getLinearSyncPolicy(db, workspaceId);
  if (policy.mode === 'off') {
    return { ran: false, reason: 'policy_off', policy, proposals_created: 0, auto_closed: 0 };
  }

  let client;
  try {
    client = await getLinearClient(db, workspaceId);
  } catch (err) {
    return { ran: false, reason: err?.code || 'linear_not_connected', connected: false, proposals_created: 0, auto_closed: 0 };
  }

  const jcfg = jevConfig(env);
  if (!jcfg) {
    return {
      ran: false,
      reason: 'jev_not_configured',
      connected: true,
      jev_configured: false,
      message: 'Set OPENROUTER_API_KEY or TYPESAFE_API_KEY on the API server to enable Jev confidence scoring.',
      proposals_created: 0,
      auto_closed: 0,
    };
  }

  const sinceIso = new Date(Date.now() - Math.max(1, lookbackHours) * 3600_000).toISOString();
  const [issues, obsRes] = await Promise.all([
    fetchOpenLinearIssues(client, 40),
    db
      .from('observations')
      .select('id, entity_id, kind, property, source, value, raw, observed_at')
      .eq('workspace_id', workspaceId)
      .gte('observed_at', sinceIso)
      .order('observed_at', { ascending: false })
      .limit(80),
  ]);

  if (obsRes.error) throw obsRes.error;
  const observations = (obsRes.data ?? [])
    .map((o) => ({ ...o, _text: observationTextOf(o) }))
    .filter((o) => o._text.length >= 16);

  // Pair candidates using fast lexical filter before calling Jev (keeps latency & cost tiny).
  const pairs = [];
  for (const issue of issues) {
    let best = null;
    for (const obs of observations) {
      const score = lexicalOverlap(issue, obs._text);
      if (score >= 1 && (!best || score > best.score)) {
        best = { issue, obs, score };
      }
    }
    if (best) pairs.push(best);
  }

  let proposalsCreated = 0;
  let autoClosed = 0;
  const results = [];

  for (const { issue, obs } of pairs.slice(0, 15)) {
    let verdict;
    try {
      verdict = await scoreCandidateWithJev(
        issue,
        obs._text,
        { source: obs.source || obs.property || obs.kind, occurred_at: obs.observed_at },
        { key: jcfg.key, provider: jcfg.provider, model: jcfg.model },
      );
    } catch {
      continue;
    }

    if (verdict.choice !== 'clearly_done' || verdict.confidence < policy.recommend_threshold) {
      continue;
    }

    const shouldAutoClose =
      policy.mode === 'auto_high_confidence' && verdict.confidence >= policy.auto_close_threshold;

    let finalStatus = 'pending';
    if (shouldAutoClose) {
      try {
        await closeLinearIssue(client, {
          issueId: issue.id,
          teamId: issue.team?.id,
          note: `Auto-closed by Root (${verdict.model}, ${Math.round(verdict.confidence * 100)}% confidence) based on ${obs.source || obs.property || obs.kind}: "${obs._text.slice(0, 220)}"`,
        });
        finalStatus = 'auto_closed';
        autoClosed += 1;
      } catch {
        finalStatus = 'pending';
      }
    }

    const row = {
      workspace_id: workspaceId,
      action: 'close',
      issue_id: issue.id,
      issue_key: issue.identifier,
      issue_title: issue.title,
      issue_url: issue.url ?? null,
      team_id: issue.team?.id ?? null,
      previous_state_id: issue.state?.id ?? null,
      observation_id: obs.id,
      entity_id: obs.entity_id ?? null,
      source: obs.source || obs.property || obs.kind || 'activity',
      quote: obs._text.slice(0, 420),
      occurred_at: obs.observed_at ?? null,
      confidence: verdict.confidence,
      model: verdict.model,
      reason: `Matched ${obs.source || obs.property || obs.kind || 'activity'} activity confirming completion`,
      status: finalStatus,
      decided_at: finalStatus === 'auto_closed' ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    };

    const { error: upsertErr } = await db
      .from('linear_issue_proposals')
      .upsert(row, { onConflict: 'workspace_id,issue_key,observation_id', ignoreDuplicates: true });

    if (!upsertErr) {
      proposalsCreated += 1;
      results.push({ issue_key: issue.identifier, status: finalStatus, confidence: verdict.confidence });
    }
  }

  return {
    ran: true,
    connected: true,
    jev_configured: true,
    issues_checked: issues.length,
    observations_checked: observations.length,
    candidates_scored: Math.min(pairs.length, 15),
    proposals_created: proposalsCreated,
    auto_closed: autoClosed,
    results,
  };
}
