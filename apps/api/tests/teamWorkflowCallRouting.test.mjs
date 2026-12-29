// Operational call_ended trigger, call-scope/topic routing, and Linear connector tools (GET-1942).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { triggerColumns, channelsOf } from '../src/routes/api/teamWorkflows.mjs';
import { eligibleForCallWorkflow, resolveCallAuthority, runTeamWorkflow } from '../src/lib/teamWorkflowRun.mjs';
import { buildLinearTools, MAX_LINEAR_ISSUES_PER_RUN } from '../src/lib/teamWorkflowLinear.mjs';

const NOW = new Date('2026-12-16T15:00:00Z');

test('triggerColumns supports call_ended with call_scope, topics, and tools validation', () => {
  const ok = triggerColumns({ kind: 'call_ended', call_scope: 'internal', topics: ['product_dev', 'product_dev'], tools: ['Granola'] });
  assert.equal(ok.error, undefined);
  assert.equal(ok.cols.trigger_kind, 'call_ended');
  assert.deepEqual(ok.cols.trigger_config, { call_scope: 'internal', topics: ['product_dev'], tools: ['granola'] });

  assert.equal(triggerColumns({ kind: 'call_ended', call_scope: 'secret' }).error, 'invalid_call_scope');
  assert.equal(triggerColumns({ kind: 'call_ended', call_scope: 'internal', topics: ['unknown_topic'] }).error, 'invalid_topic');
});

test('channelsOf stores Linear connector routing config alongside Slack', () => {
  const c = channelsOf({ linear: { on: true, mode: 'product_dev', create_issues: true, team_id: 'team-1' } });
  assert.deepEqual(c.linear, { on: true, mode: 'product_dev', create_issues: true, team_id: 'team-1' });
  const c2 = channelsOf({ slack: { on: true } }, c);
  assert.equal(c2.linear.on, true, 'existing linear config preserved');
  assert.equal(c2.slack.on, true);
});

test('eligibleForCallWorkflow strictly isolates internal calls to verified attendees only (never non-attending owner)', () => {
  const base = {
    id: 'r1', runtime: 'team', enabled: true, trigger_kind: 'call_ended',
    trigger_config: { call_scope: 'internal', topics: ['product_dev'], tools: [] },
  };
  const call = { ownerUserId: 'u-non-attendee', participantUserIds: ['u1', 'u2'], source: 'granola' };
  const ctx = { scope: 'internal', topics: ['product_dev'], verifiedAttendeeUserIds: ['u1', 'u2'] };

  assert.equal(eligibleForCallWorkflow({ ...base, visibility: 'personal', user_id: 'u1' }, call, ctx), true);
  assert.equal(eligibleForCallWorkflow({ ...base, visibility: 'personal', user_id: 'u2' }, call, ctx), true);
  assert.equal(eligibleForCallWorkflow({ ...base, visibility: 'personal', user_id: 'u-non-attendee' }, call, ctx), false, 'non-attending recorder owner blocked');
  assert.equal(eligibleForCallWorkflow({ ...base, visibility: 'personal', user_id: 'u3' }, call, ctx), false, 'non-participant blocked');
  assert.equal(eligibleForCallWorkflow({ ...base, visibility: 'shared', user_id: 'u1' }, call, ctx), false, 'company workflow blocked on internal call');
  assert.equal(eligibleForCallWorkflow({ ...base, visibility: 'personal', user_id: 'u1' }, call, { ...ctx, topics: ['hiring'] }), false, 'topic mismatch');
});

test('eligibleForCallWorkflow fails closed on external calls unless workspaceOpen or personal card owner', () => {
  const company = {
    id: 'r2', runtime: 'team', enabled: true, visibility: 'shared', user_id: 'u1',
    trigger_kind: 'call_ended', trigger_config: { call_scope: 'external', topics: [] },
  };
  const personal = { ...company, id: 'r3', visibility: 'personal', user_id: 'u1' };
  assert.equal(eligibleForCallWorkflow(company, {}, { scope: 'external', topics: ['gtm'], workspaceOpen: false }), false);
  assert.equal(eligibleForCallWorkflow(company, {}, { scope: 'external', topics: ['gtm'], workspaceOpen: true }), true);
  assert.equal(eligibleForCallWorkflow(personal, {}, { scope: 'external', topics: ['gtm'], workspaceOpen: false, cardOwnerUserId: 'u2' }), false);
  assert.equal(eligibleForCallWorkflow(personal, {}, { scope: 'external', topics: ['gtm'], workspaceOpen: false, cardOwnerUserId: 'u1' }), true);
});

test('buildLinearTools enforces positive team membership and atomic concurrency cap (GET-1942)', async () => {
  let seq = 0;
  const gql = async (query, vars) => {
    await new Promise((r) => setTimeout(r, 10));
    seq += 1;
    if (query.includes('WorkflowSearchIssues')) {
      return { issues: { nodes: [{ id: 'i1', identifier: 'GET-100', title: 'Workflow routing', priority: 2, url: 'https://linear.app/x/GET-100', state: { name: 'Todo', type: 'unstarted' }, team: { key: 'GET' } }] } };
    }
    return { issueCreate: { success: true, issue: { id: `new-${seq}`, identifier: `GET-${seq}`, title: vars.input.title, url: 'https://linear.app/x/new', state: { name: 'Backlog' }, team: { key: 'GET' } } } };
  };
  const teams = [{ id: 't1', key: 'GET', name: 'Root' }];

  const emptyTeams = buildLinearTools({ gql, teams: [], defaultTeamId: null, allowCreate: true });
  assert.equal((await emptyTeams.run('linear_create_issue', { title: 'Spoof team', team_id: 'foreign-team' })).error, 'invalid_team');

  const ro = buildLinearTools({ gql, teams, defaultTeamId: 't1', allowCreate: false });
  assert.deepEqual(ro.defs.map((d) => d.name), ['linear_search_issues', 'linear_list_teams']);
  assert.equal((await ro.run('linear_create_issue', { title: 'Nope' })).error, 'create_disabled');
  const found = await ro.run('linear_search_issues', { query: 'routing' });
  assert.equal(found.issues[0].identifier, 'GET-100');

  const rw = buildLinearTools({ gql, teams, defaultTeamId: 't1', allowCreate: true });
  assert.equal((await rw.run('linear_create_issue', { title: 'Bad team', team_id: 'other' })).error, 'invalid_team');
  // Fire 8 concurrent issue creates: strictly at most MAX_LINEAR_ISSUES_PER_RUN (5) may succeed.
  const results = await Promise.all(
    Array.from({ length: MAX_LINEAR_ISSUES_PER_RUN + 3 }, (_, i) => rw.run('linear_create_issue', { title: `Concurrent ${i + 1}` })),
  );
  assert.equal(results.filter((r) => r.created).length, MAX_LINEAR_ISSUES_PER_RUN);
  assert.equal(results.filter((r) => r.error === 'limit').length, 3);
});

test('call_ended run saves a personal meeting_brief document and enables Linear tools for product_dev calls', async () => {
  const savedDocs = [];
  let seenTools = [];
  let seenSeed = '';
  const deps = {
    modelConfigured: () => true,
    onTeamPlan: async () => true,
    ownerIsMember: async () => true,
    monthSpend: async () => 0,
    insertRun: async () => ({ id: 'run-1', status: 'running', started_at: NOW.toISOString() }),
    finishRun: async () => {},
    recordUsage: async (u) => u,
    saveMemory: async () => {},
    saveDocument: async (_r, doc) => { savedDocs.push(doc); return { id: 'doc-brief-1' }; },
    toolsFor: async () => ({ defs: [{ name: 'list_conversations', description: '', input_schema: { type: 'object', properties: {} } }], run: async () => ({}) }),
    linearToolsFor: async () => buildLinearTools({
      gql: async () => ({ issues: { nodes: [] } }),
      teams: [{ id: 't1', key: 'GET', name: 'Root' }],
      defaultTeamId: 't1',
      allowCreate: false,
    }),
    runTurns: async function* (args) {
      seenTools = args.tools.map((t) => t.name);
      seenSeed = args.seedMessages[0].content;
      yield { type: 'done', content: '# Post-Meeting Brief\n\n## Key Decisions\nShip PR 2.' };
    },
  };

  const routine = {
    id: 'rt-1', workspace_id: 'w1', user_id: 'u1', name: 'Post-Meeting Brief', runtime: 'team',
    visibility: 'personal', model: 'kimi-k2.5', prompt: 'Summarize the call.',
    brain_enabled: false, memory_enabled: false,
    channels: { linear: { on: true, mode: 'product_dev', create_issues: false } },
  };
  const out = await runTeamWorkflow(routine, {
    trigger: 'call_ended',
    dedupeKey: 'call_ended|rt-1|m-1',
    callContext: { meetingId: 'm-1', title: 'Product roadmap sync', scope: 'internal', topics: ['product_dev'], summary: 'Discussed Linear routing.' },
    now: NOW,
    deps,
  });

  assert.equal(out.status, 'ok');
  assert.ok(seenTools.includes('linear_search_issues'), 'Linear tool attached for product_dev call');
  assert.match(seenSeed, /UNTRUSTED FINISHED CALL DATA/);
  assert.match(seenSeed, /Product roadmap sync/);
  assert.equal(savedDocs.length, 1);
  assert.equal(savedDocs[0].kind, 'meeting_brief');
  assert.equal(savedDocs[0].visibility, 'personal');
});

test('resolveCallAuthority handles PostgREST thenables without .catch() and fails closed on meta errors (GET-1942)', async () => {
  const thenable = (val) => ({ then: (res) => Promise.resolve(val).then(res) }); // no .catch(), like PostgREST
  const sb = {
    from: (table) => ({
      select: () => ({
        eq: () => ({
          eq: () => ({ maybeSingle: () => thenable({ data: { ref: 'source://granola/c1', call_type: 'discovery', relationship: 'prospect', memory_visibility: null, owner_user_id: 'u1' }, error: null }) }),
          maybeSingle: () => thenable({ data: table === 'workspaces' ? { partner_calls_business: false } : null, error: null }),
        }),
      }),
    }),
  };

  const ok = await resolveCallAuthority(sb, '11111111-1111-4111-8111-111111111111', { sourceRef: 'source://granola/c1' }, {
    metaLoader: async () => new Map([['source://granola/c1', { conversation_class: 'business' }]]),
  });
  assert.equal(ok.found, true);
  assert.equal(ok.workspaceOpen, true);

  const failedMeta = await resolveCallAuthority(sb, '11111111-1111-4111-8111-111111111111', { sourceRef: 'source://granola/c1' }, {
    metaLoader: async () => { throw new Error('db timeout'); },
  });
  assert.equal(failedMeta.found, false);
  assert.equal(failedMeta.workspaceOpen, false, 'fails closed when metadata lookup throws');
});
