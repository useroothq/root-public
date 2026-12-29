// In-app workflows on the Team plan (GET-1438): the runtime (cap, usage, output, memory), what a run
// may read (shareable only, as its owner), who may edit, the schedule, and the plan gate.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  addUsage, costOf, usageRow, monthStart, systemPrompt, splitHeadline, claimTeamRun, executeTeamRun, runTeamWorkflow, isTeamWorkflow, mayReadRunOutput,
} from '../src/lib/teamWorkflowRun.mjs';
import { pruneUnshareable, collectRefs, shareableOf, ownerRequestFields, READ_TOOLS } from '../src/lib/teamWorkflowTools.mjs';
import { canEditTeam, canSeeTeam, triggerColumns, channelsOf, rowOut, makeTeamWorkflowsRouter } from '../src/routes/api/teamWorkflows.mjs';
import { TEAM_WORKFLOW_MODELS, teamWorkflowModel, DEFAULT_TEAM_WORKFLOW_MODEL, MONTHLY_SPEND_CAP_USD, modelsForApp } from '../src/config/teamWorkflowModels.mjs';

const NOW = new Date('2026-11-19T15:00:00Z');
const routine = (over = {}) => ({
  id: 'r1', workspace_id: 'w1', user_id: 'u1', name: 'Weekly pipeline note', description: 'What moved this week',
  runtime: 'team', model: 'kimi-k2.6', prompt: 'Summarise what moved in the pipeline this week.', enabled: true,
  trigger_kind: 'clock', visibility: 'shared', memory_enabled: false, memory_md: null, ...over,
});

/** An in-memory store standing in for Supabase, and a scripted model. */
function fakeDeps({ spent = 0, member = true, configured = true, team = true, turns = null } = {}) {
  const calls = { runs: [], finished: [], usage: [], docs: [], memory: [], turns: 0, tools: [] };
  const deps = {
    calls,
    modelConfigured: () => configured,
    onTeamPlan: async () => team,
    ownerIsMember: async () => member,
    monthSpend: async () => spent,
    insertRun: async (r) => { const run = { id: `run${calls.runs.length + 1}`, ...r }; calls.runs.push(run); return run; },
    finishRun: async (run, patch) => { calls.finished.push({ run, patch }); },
    recordUsage: async (row) => { calls.usage.push(row); return row; },
    saveDocument: async (_r, d) => { calls.docs.push(d); return { id: 'doc1' }; },
    saveMemory: async (_r, md) => { calls.memory.push(md); },
    toolsFor: async () => ({
      defs: READ_TOOLS.map(({ name, description, input_schema }) => ({ name, description, input_schema })),
      run: async (name, input) => { calls.tools.push({ name, input }); return { accounts: [{ entity_id: 'a1', name: 'Harborline' }] }; },
    }),
    runTurns: turns ?? async function* ({ runTool, onUsage, tools }) {
      calls.turns += 1;
      calls.toolNames = tools.map((t) => t.name);
      await runTool('find_accounts', { search: 'Harborline' });
      if (tools.some((t) => t.name === 'update_memory')) await runTool('update_memory', { markdown: 'Harborline went quiet.' });
      onUsage({ input_tokens: 1000, output_tokens: 200, cost: 0.0012 });
      onUsage({ input_tokens: 500, output_tokens: 100, cost: 0.0008 });
      yield { type: 'tool_end', name: 'find_accounts', status: 'ok', duration_ms: 12 };
      yield { type: 'done', content: '# Two deals moved\n\n## What moved\nHarborline went to Proposal.' };
    },
  };
  return deps;
}

// ── Models ──
test('the model list is one config: OpenAI direct + open models on OpenRouter, GPT-6.1 Tera default (GET-1944, GET-1959)', () => {
  assert.equal(DEFAULT_TEAM_WORKFLOW_MODEL, 'gpt-6.1-tera');
  assert.ok(TEAM_WORKFLOW_MODELS.length >= 7);
  for (const m of TEAM_WORKFLOW_MODELS) {
    assert.ok(m.provider === 'openai' || m.provider === 'openrouter', m.id);
    assert.ok(m.apiModelId && m.baseURL && m.apiKeyEnv, m.id);
    assert.ok(m.inPerMTok > 0 && m.outPerMTok > 0 && m.context > 0, m.id);
  }
  assert.equal(teamWorkflowModel('nope').id, 'gpt-6.1-tera');
  assert.equal(modelsForApp().find((m) => m.default).id, 'gpt-6.1-tera');
  assert.equal('inPerMTok' in modelsForApp()[0], false, 'the app gets no rate card');
});

// ── Usage ──
test('usage: OpenRouter\'s cost when every call reported it, else the config price; billable is cost x markup', () => {
  const m = teamWorkflowModel('kimi-k2.6');
  let t = addUsage(null, { input_tokens: 1000, output_tokens: 200, cost: 0.002 });
  t = addUsage(t, { input_tokens: 500, output_tokens: 100, cache_read_input_tokens: 300, cost: 0.001 });
  assert.equal(t.input_tokens, 1800);
  assert.equal(t.output_tokens, 300);
  assert.deepEqual(costOf(m, t, 1), { cost_usd: 0.003, billable_usd: 0.003 });
  assert.deepEqual(costOf(m, t, 1.5), { cost_usd: 0.003, billable_usd: 0.0045 });
  const unreported = addUsage(null, { input_tokens: 1_000_000, output_tokens: 1_000_000 });
  assert.equal(costOf(m, unreported, 1).cost_usd, Math.round((m.inPerMTok + m.outPerMTok) * 1e6) / 1e6);
  const row = usageRow({ routine: routine(), runId: 'run1', model: m, total: t, now: NOW });
  assert.equal(row.model, 'kimi-k2.6');
  assert.equal(row.provider_model, 'moonshotai/kimi-k2.6');
  assert.equal(row.workspace_id, 'w1');
  assert.equal(row.routine_id, 'r1');
  assert.equal(row.user_id, 'u1');
  assert.equal(monthStart(NOW), '2026-11-01T00:00:00.000Z');
});

// ── The runtime ──
test('a run: the instructions on the chosen OpenRouter model, read-only tools, output filed as a page, usage recorded', async () => {
  const deps = fakeDeps();
  let seen = null;
  const inner = deps.runTurns;
  deps.runTurns = (args) => { seen = args; return inner(args); };
  const out = await runTeamWorkflow(routine({ model: 'glm-5.2' }), { trigger: 'test', now: NOW, deps });
  assert.equal(out.status, 'ok');
  assert.equal(seen.model.modelId, 'z-ai/glm-5.2');
  assert.equal(seen.model.baseURL, 'https://openrouter.ai/api/v1');
  assert.equal(seen.model.apiKeyEnv, 'OPENROUTER_API_KEY');
  assert.equal(seen.seedMessages[0].content, 'Summarise what moved in the pipeline this week.');
  assert.deepEqual(deps.calls.toolNames.sort(), [...READ_TOOLS.map((t) => t.name), 'suggest_brain_update'].sort(), 'read tools and the Brain suggestion (Brain on by default), no memory tool when memory is off');
  assert.equal(deps.calls.docs.length, 1);
  assert.equal(deps.calls.docs[0].headline, 'Two deals moved');
  assert.match(deps.calls.docs[0].markdown, /## What moved/);
  assert.equal(deps.calls.usage.length, 1);
  assert.equal(deps.calls.usage[0].input_tokens, 1500);
  assert.equal(deps.calls.usage[0].output_tokens, 300);
  assert.equal(deps.calls.usage[0].cost_usd, 0.002);
  assert.equal(deps.calls.usage[0].run_id, 'run1');
  const fin = deps.calls.finished[0].patch;
  assert.equal(fin.status, 'ok');
  assert.equal(fin.document_id, 'doc1');
  assert.equal(fin.step_log[0].usage.cost_usd, 0.002);
  assert.equal(deps.calls.memory.length, 0);
});

test('Personal: output saves as a personal document and stays private to its owner, even after a switch to Company (GET-1941)', async () => {
  const deps = fakeDeps();
  const out = await runTeamWorkflow(routine({ visibility: 'personal' }), { trigger: 'test', now: NOW, deps });
  assert.equal(out.status, 'ok');
  assert.equal(out.document_id, 'doc1');
  assert.equal(deps.calls.docs.length, 1, 'saves a personal document');
  assert.equal(deps.calls.docs[0].visibility, 'personal', 'document visibility is strictly personal');
  const fin = deps.calls.finished[0].patch;
  assert.equal(fin.document_id, 'doc1');
  assert.equal(fin.state.private_to, 'u1');
  assert.equal(fin.state.trigger, 'test');
  assert.equal(fin.state.output.headline, 'Two deals moved');
  assert.match(fin.state.output.markdown, /## What moved/);
  assert.equal(deps.calls.usage.length, 1, 'usage is recorded either way');
  const run = { state: fin.state, document_id: fin.document_id };
  assert.equal(mayReadRunOutput(run, 'u1'), true);
  assert.equal(mayReadRunOutput(run, 'u2'), false, 'a teammate never reads it, whatever the workflow is now');
  assert.equal(mayReadRunOutput(run, null), false);
  assert.equal(mayReadRunOutput({ state: { trigger: 'test' }, document_id: 'd' }, 'u2'), true, 'a Company run is a page');
});

test('memory on: the note is in the prompt and the run rewrites it', async () => {
  const deps = fakeDeps();
  let system = '';
  const inner = deps.runTurns;
  deps.runTurns = (args) => { system = args.system; return inner(args); };
  await runTeamWorkflow(routine({ memory_enabled: true, memory_md: 'Watch Fernpoint.' }), { trigger: 'test', now: NOW, deps });
  assert.match(system, /Watch Fernpoint\./);
  assert.ok(deps.calls.toolNames.includes('update_memory'));
  assert.deepEqual(deps.calls.memory, ['Harborline went quiet.']);
});

test('the spend cap refuses a run before any model call, and Run history says why', async () => {
  const deps = fakeDeps({ spent: MONTHLY_SPEND_CAP_USD });
  const out = await runTeamWorkflow(routine(), { trigger: 'schedule', dedupeKey: 'clock|x', now: NOW, deps });
  assert.equal(out.status, 'skipped');
  assert.equal(out.reason, 'spend_cap');
  assert.equal(deps.calls.turns, 0);
  assert.equal(deps.calls.usage.length, 0);
  assert.equal(deps.calls.runs[0].status, 'skipped');
  assert.match(deps.calls.runs[0].error, /monthly workflow limit/);
});

test('no run without instructions, an owner in the workspace, the Team plan, or a configured model', async () => {
  for (const [r, d, code] of [
    [routine({ prompt: '  ' }), fakeDeps(), 'no_instructions'],
    [routine(), fakeDeps({ member: false }), 'owner_left'],
    [routine({ user_id: null }), fakeDeps(), 'owner_left'],
    [routine(), fakeDeps({ team: false }), 'not_team'],
    [routine(), fakeDeps({ configured: false }), 'model_not_configured'],
  ]) {
    const out = await claimTeamRun(r, { trigger: 'test', now: NOW, deps: d });
    assert.equal(out.refused?.code, code);
    assert.equal(d.calls.turns, 0);
  }
});

test('a failed run keeps the usage it spent and says what broke', async () => {
  const deps = fakeDeps({
    turns: async function* ({ onUsage }) { onUsage({ input_tokens: 10, output_tokens: 5, cost: 0.0001 }); throw new Error('model call failed: 502'); },
  });
  const out = await runTeamWorkflow(routine(), { trigger: 'test', now: NOW, deps });
  assert.equal(out.status, 'error');
  assert.match(out.error, /502/);
  assert.equal(deps.calls.usage.length, 1);
  assert.equal(deps.calls.finished[0].patch.status, 'error');
  assert.equal(deps.calls.docs.length, 0);
});

test('a duplicate scheduled occurrence is skipped (the dedupe key holds)', async () => {
  const deps = fakeDeps();
  deps.insertRun = async () => null;
  const out = await runTeamWorkflow(routine(), { trigger: 'schedule', dedupeKey: 'clock|slot', now: NOW, deps });
  assert.equal(out.status, 'skipped');
});

test('the prompt: read-only, no invented facts, markdown output', () => {
  const p = systemPrompt(routine(), { now: NOW });
  assert.match(p, /only READ/);
  assert.match(p, /never invent/);
  assert.doesNotMatch(p, /MEMORY NOTE/);
  assert.deepEqual(splitHeadline('# Hi\n\n## A\nb'), { headline: 'Hi', body: '## A\nb' });
  assert.equal(isTeamWorkflow({ runtime: 'team' }), true);
  assert.equal(isTeamWorkflow({ runtime: null, steps: [] }), false);
});

// ── What a run may read ──
test('the tools act as the owner with a member read-only key, never as admin', () => {
  const f = ownerRequestFields(routine(), 'owner');
  assert.equal(f.memberUserId, 'u1');
  assert.equal(f.viewerScope, 'member');
  assert.equal(f.keyCapability, 'read_only');
  assert.equal(f.noContent, false);
  assert.equal(f.workspaceId, 'w1');
});

test('only what the owner can share reaches the model: partner, private and unclassed conversations are cut, and personal facts', () => {
  const cards = new Map([
    ['source://fireflies/biz', { ref: 'source://fireflies/biz', call_type: 'discovery', relationship: 'prospect', memory_visibility: null }],
    ['source://fireflies/partner', { ref: 'source://fireflies/partner', memory_visibility: null }],
    ['source://fireflies/private', { ref: 'source://fireflies/private', memory_visibility: 'private' }],
    ['source://fireflies/shared', { ref: 'source://fireflies/shared', memory_visibility: 'shared' }],
  ]);
  const metas = new Map([
    ['source://fireflies/biz', { conversation_class: 'business' }],
    ['source://fireflies/partner', { conversation_class: 'partner' }],
  ]);
  const refs = ['source://fireflies/biz', 'source://fireflies/partner', 'source://fireflies/private', 'source://fireflies/shared', 'source://gmail/unknown'];
  const ok = shareableOf(refs, { cards, metas });
  assert.deepEqual([...ok].sort(), ['source://fireflies/biz', 'source://fireflies/shared']);
  assert.ok(shareableOf(['source://fireflies/partner'], { cards, metas, partnerIsBusiness: true }).has('source://fireflies/partner'));

  const output = {
    conversations: refs.map((ref) => ({ ref, title: ref })),
    facts: [{ text: 'Budget is 40k', visibility: 'shared' }, { text: 'My own note', visibility: 'personal' }],
    said: [{ quote: 'We need SSO', source_ref: 'source://fireflies/partner' }, { quote: 'Price is fine', source_ref: 'source://fireflies/biz' }],
    personal_md: 'my brain file',
  };
  assert.equal(collectRefs(output).size, 5);
  const clean = pruneUnshareable(output, ok);
  assert.deepEqual(clean.conversations.map((c) => c.ref), ['source://fireflies/biz', 'source://fireflies/shared']);
  assert.deepEqual(clean.facts.map((f) => f.text), ['Budget is 40k']);
  assert.deepEqual(clean.said.map((s) => s.quote), ['Price is fine']);
  assert.equal('personal_md' in clean, false);
  assert.equal(output.facts.length, 2, 'never mutates');
});

test('personal workflow reads its owner\'s internal calls and personal facts, never another member\'s private calls (GET-1941)', () => {
  const cards = new Map([
    ['source://granola/my-internal', { ref: 'source://granola/my-internal', call_type: 'internal', relationship: 'teammate', memory_visibility: 'private', owner_user_id: 'u1' }],
    ['source://granola/other-internal', { ref: 'source://granola/other-internal', call_type: 'internal', relationship: 'teammate', memory_visibility: 'private', owner_user_id: 'u2' }],
    ['source://fireflies/biz', { ref: 'source://fireflies/biz', call_type: 'discovery', relationship: 'prospect', memory_visibility: null, owner_user_id: 'u2' }],
  ]);
  const metas = new Map([['source://fireflies/biz', { conversation_class: 'business' }]]);
  const refs = [...cards.keys()];

  const companyOk = shareableOf(refs, { cards, metas });
  assert.deepEqual([...companyOk], ['source://fireflies/biz']);

  const personalOk = shareableOf(refs, { cards, metas, personalOwnerId: 'u1' });
  assert.deepEqual([...personalOk].sort(), ['source://fireflies/biz', 'source://granola/my-internal']);

  const raw = {
    conversations: refs.map((ref) => ({ ref, visibility: ref.includes('internal') ? 'personal' : 'shared' })),
    facts: [
      { text: 'Owner private note', visibility: 'personal', owner_user_id: 'u1' },
      { text: 'Teammate private note', visibility: 'personal', owner_user_id: 'u2' },
    ],
  };
  const clean = pruneUnshareable(raw, personalOk, { allowPersonal: true, personalOwnerId: 'u1' });
  assert.deepEqual(clean.conversations.map((c) => c.ref).sort(), ['source://fireflies/biz', 'source://granola/my-internal']);
  assert.deepEqual(clean.facts.map((f) => f.text), ['Owner private note']);
  assert.equal(pruneUnshareable({ private: true, text: 'secret' }, personalOk, { allowPersonal: true }).text, undefined, 'no owner id refuses private objects');
});

test('the read tools are GETs on the same /v2 routes the MCP tools use', () => {
  const paths = Object.fromEntries(READ_TOOLS.map((t) => [t.name, t.path({ id: 'x', path: 'icp.md', q: 'q' })]));
  assert.equal(paths.get_account, '/v2/accounts/x');
  assert.equal(paths.find_accounts, '/v2/accounts');
  assert.equal(paths.search_conversations, '/v2/conversations/search');
  assert.equal(paths.read_conversation, '/v2/conversations/source');
  assert.equal(paths.gtm_brain, '/v2/gtm-brain/file');
  assert.ok(READ_TOOLS.every((t) => !/record|save|write|send|update/.test(t.name)), 'nothing that writes');
});

// ── Who may edit ──
test('Company: any member edits and tests it; Personal: only its owner; a viewer never', () => {
  const company = routine({ visibility: 'shared', user_id: 'u1' });
  const personal = routine({ visibility: 'personal', user_id: 'u1' });
  assert.equal(canEditTeam(company, { userId: 'u2', role: 'member' }), true);
  assert.equal(canEditTeam(company, { userId: 'u2', role: 'viewer' }), false);
  assert.equal(canEditTeam(personal, { userId: 'u1', role: 'member' }), true);
  assert.equal(canEditTeam(personal, { userId: 'u2', role: 'admin' }), false);
  assert.equal(canSeeTeam(personal, { userId: 'u2' }), false);
  assert.equal(canSeeTeam(company, { userId: 'u2' }), true);
  assert.equal(canEditTeam(company, { userId: null, role: 'admin' }), false, 'a workspace key owns nothing');
});

// ── The trigger ──
test('triggers: manual runs only on Test; a schedule is checked; the other kinds come later', () => {
  assert.equal(triggerColumns({ kind: 'manual' }).cols.trigger_kind, 'manual');
  const w = triggerColumns({ kind: 'clock', frequency: 'weekly', at: '07:30', day_of_week: 1, timezone: 'Europe/Berlin' }).cols;
  assert.deepEqual([w.trigger_kind, w.frequency, w.at_time, w.day_of_week, w.timezone, w.offset_minutes], ['clock', 'weekly', '07:30', 1, 'Europe/Berlin', null]);
  assert.equal(triggerColumns({ kind: 'clock', frequency: 'monthly', day_of_month: 3 }).cols.day_of_month, 3);
  assert.equal(triggerColumns({ kind: 'clock', frequency: 'hourly' }).error, 'invalid_frequency');
  assert.equal(triggerColumns({ kind: 'clock', at: '25:00' }).error, 'invalid_time');
  assert.equal(triggerColumns({ kind: 'clock', timezone: 'Mars/Base' }).error, 'invalid_timezone');
  assert.equal(triggerColumns({ kind: 'call_ended', call_scope: 'internal', topics: ['product_dev'] }).cols.trigger_kind, 'call_ended');
  assert.equal(triggerColumns({ kind: 'deal_closed_won' }).error, 'unsupported_trigger');
});

test('channels: Slack is stored with an identity; an avatar must be a small image', () => {
  const c = channelsOf({ slack: { on: true, identity_name: 'Pipeline bot', avatar: 'data:image/png;base64,AAAA' } });
  assert.deepEqual(c.slack, { on: true, identity_name: 'Pipeline bot', avatar: 'data:image/png;base64,AAAA' });
  assert.equal(channelsOf({ slack: { avatar: 'javascript:alert(1)' } }, c).slack.avatar, 'data:image/png;base64,AAAA');
  assert.equal(channelsOf({ slack: { avatar: null } }, c).slack.avatar, null);
  assert.equal(channelsOf({ slack: { on: false } }, c).slack.identity_name, 'Pipeline bot');
});

test('a row: an agent-made workflow is listed but not editable here', () => {
  const viewer = { userId: 'u1', role: 'admin' };
  const team = rowOut(routine(), { viewer });
  assert.equal(team.runtime, 'team');
  assert.equal(team.visibility, 'company');
  assert.equal(team.model.label, 'Kimi K2.6');
  assert.equal(team.can_edit, true);
  const agent = rowOut(routine({ runtime: null, model: null, steps: [{ type: 'agent' }] }), { viewer });
  assert.equal(agent.runtime, 'agent');
  // The model that runs, by name (GET-1517): never "Root default", never a family.
  assert.equal(agent.model.label, 'GLM 5.2', 'never just "Your agent" (GET-1473) or "default"');
  assert.equal(agent.model.source_label, 'Root models');
  assert.equal(agent.can_edit, false);
  const agentRow = (steps, opts = {}) => rowOut(routine({ runtime: null, model: null, user_id: 'u1', steps }), { viewer, ...opts }).model;
  // On credits a legacy tier runs what it always ran there: the writing model, not Sonnet.
  assert.equal(agentRow([{ type: 'agent', config: { model: 'sonnet' } }]).label, 'GLM 5.2');
  assert.equal(agentRow([{ type: 'agent', config: { model: 'deepseek-v4.1-flash' } }]).label, 'DeepSeek V4.1 Flash');
  assert.equal(agentRow([{ type: 'agent' }], { writing: 'moonshotai/kimi-k2.6' }).label, 'Kimi K2.6', 'the deploy\'s writing model, named');
  // On the owner's own plan: the model their runner runs.
  assert.equal(agentRow([{ type: 'agent' }], { aiSource: 'own_plan', runners: new Map([['u1', 'claude']]) }).label, 'Claude Haiku 5.5');
  assert.equal(agentRow([{ type: 'agent', config: { model: 'sonnet' } }], { aiSource: 'own_plan', runners: new Map([['u1', 'claude']]) }).label, 'Claude Sonnet 5');
  const codex = agentRow([{ type: 'agent', config: { model: 'opus' } }], { aiSource: 'own_plan', runners: new Map([['u1', 'codex']]) });
  assert.deepEqual([codex.label, codex.effort], ['GPT-6.1 Sol', 'high']);
  assert.equal(agentRow([{ type: 'slack' }]), null, 'no AI step, no model');
  assert.match(agentRow([{ type: 'agent' }], { aiSource: 'own_plan' }).label, /no runner connected/, 'own plan, owner has no runner');
});

// ── The plan gate ──
test('in-app workflows are on every plan (GET-1445): the route has no plan gate', async () => {
  const { readFile } = await import('node:fs/promises');
  const index = await readFile(new URL('../src/index.mjs', import.meta.url), 'utf8');
  assert.match(index, /verifyAuthEither, teamWorkflowsRouter\)/);
  assert.doesNotMatch(index, /requireTeam/);
});

test('the router refuses a viewer and an agent-made workflow, and only its owner may make one personal', async () => {
  const rows = new Map([['00000000-0000-4000-8000-000000000001', routine({ id: '00000000-0000-4000-8000-000000000001', runtime: null, steps: [{ type: 'agent' }] })],
    ['00000000-0000-4000-8000-000000000002', routine({ id: '00000000-0000-4000-8000-000000000002', user_id: 'u9' })]]);
  const fakeDb = {
    from: () => {
      const q = { _id: null, select() { return q; }, eq(col, v) { if (col === 'id') q._id = v; return q; }, maybeSingle: async () => ({ data: rows.get(q._id) ?? null, error: null }) };
      return q;
    },
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.workspaceId = 'w1'; req.internalUserId = req.headers['x-user']; req.workspaceRole = req.headers['x-role']; req.viewerScope = 'member'; next(); });
  app.use('/t', makeTeamWorkflowsRouter({ supabase: fakeDb, deps: fakeDeps() }));
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${srv.address().port}/t`;
  try {
    const post = (path, body, user = 'u1', role = 'member') => fetch(`${base}${path}`, { method: path.endsWith('test') ? 'POST' : 'PATCH', headers: { 'content-type': 'application/json', 'x-user': user, 'x-role': role }, body: JSON.stringify(body ?? {}) });
    assert.equal((await post('/00000000-0000-4000-8000-000000000001', { name: 'x' })).status, 409, 'agent-made: ask your agent');
    assert.equal((await post('/00000000-0000-4000-8000-000000000002', { name: 'x' }, 'u1', 'viewer')).status, 403);
    assert.equal((await post('/00000000-0000-4000-8000-000000000002', { visibility: 'personal' }, 'u1')).status, 403, 'not the owner');
    assert.equal((await post('/00000000-0000-4000-8000-000000000002/test', {}, 'u1', 'viewer')).status, 403);
    assert.equal((await fetch(`${base}/models`)).status, 200);
  } finally { srv.close(); }
});

test('a private run output: its owner reads it, a teammate gets 404, even with the workflow now Company', async () => {
  const W = '00000000-0000-4000-8000-0000000000a1';
  const tables = {
    agent_routines: [routine({ id: W, visibility: 'shared', user_id: 'u1' })],
    agent_routine_runs: [{ id: 'run-p', routine_id: W, workspace_id: 'w1', document_id: null, state: { trigger: 'test', private_to: 'u1', output: { title: 't', headline: 'h', markdown: 'secret' } } }],
  };
  const fakeDb = {
    from: (t) => {
      const f = {};
      const q = { select() { return q; }, eq(c, v) { f[c] = v; return q; }, maybeSingle: async () => ({ data: (tables[t] ?? []).find((r) => Object.entries(f).every(([c, v]) => r[c] === v)) ?? null, error: null }) };
      return q;
    },
  };
  const app = express();
  app.use((req, _res, next) => { req.workspaceId = 'w1'; req.internalUserId = req.headers['x-user']; req.workspaceRole = 'member'; next(); });
  app.use('/t', makeTeamWorkflowsRouter({ supabase: fakeDb, deps: fakeDeps() }));
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  try {
    const get = (u) => fetch(`http://127.0.0.1:${srv.address().port}/t/${W}/runs/run-p/output`, { headers: { 'x-user': u } });
    const mine = await get('u1');
    assert.equal(mine.status, 200);
    assert.equal((await mine.json()).markdown, 'secret');
    assert.equal((await get('u2')).status, 404);
  } finally { srv.close(); }
});

test('the list shows Plays built here and ones the person\'s agent made (GET-1470)', async () => {
  const { readFile } = await import('node:fs/promises');
  const src = await readFile(new URL('../src/routes/api/teamWorkflows.mjs', import.meta.url), 'utf8');
  assert.match(src, /filter\(\(r\) => canSeeTeam\(r, viewer\)\)/);
  const viewer = { userId: 'u1', role: 'member' };
  const agentMade = rowOut({ id: 'a', name: 'Deals going quiet', runtime: null, enabled: true, visibility: 'personal', user_id: 'u1', trigger_kind: 'clock', steps: [{ type: 'agent', config: { model: 'root' } }] }, { viewer });
  assert.deepEqual([agentMade.runtime, agentMade.model.label, agentMade.can_edit], ['agent', 'GLM 5.2', false]);
  // No steps, only a prompt: one in-app agent turn on our chat model, named.
  const promptOnly = rowOut({ id: 'b', name: 'Old', runtime: null, enabled: true, visibility: 'personal', user_id: 'u1', trigger_kind: 'clock', prompt: 'Summarise my week' }, { viewer });
  assert.ok(promptOnly.model?.label && promptOnly.model.label !== 'Root default', promptOnly.model?.label);
});

test('the Brain switch: off, no Brain tools at all; on, a suggestion goes to the Brain, at most five a run', async () => {
  const off = fakeDeps();
  await runTeamWorkflow(routine({ brain_enabled: false }), { trigger: 'test', now: NOW, deps: off });
  assert.ok(!off.calls.toolNames.includes('gtm_brain') && !off.calls.toolNames.includes('suggest_brain_update'));

  const on = fakeDeps();
  const sent = [];
  on.suggestBrain = async (_r, input) => { sent.push(input); return { suggested: true }; };
  let replies = [];
  on.runTurns = async function* ({ runTool }) {
    for (let i = 0; i < 6; i++) replies.push(await runTool('suggest_brain_update', { path: 'brain/objections/price.md', body: 'Too expensive', evidence: { quotes: ['too pricey'] } }));
    yield { type: 'done', content: '# Done\n\nok' };
  };
  const out = await runTeamWorkflow(routine({}), { trigger: 'test', now: NOW, deps: on });
  assert.equal(out.status, 'ok');
  assert.equal(sent.length, 5);
  assert.equal(replies[5].error, 'limit');
});

test('Records counts what a Play HAS, not what it wrote: a living table is not double-counted (GET-1516)', async () => {
  const { runStats } = await import('../src/routes/api/teamWorkflows.mjs');
  const runs = [
    // The same three accounts come back on the second run, upserted in place, plus one new one.
    { routine_id: 'p1', status: 'ok', started_at: '2026-11-23T08:00:00Z', step_log: [{ type: 'save_rows', record_ids: ['a', 'b', 'c', 'd'] }] },
    { routine_id: 'p1', status: 'ok', started_at: '2026-11-22T08:00:00Z', step_log: [{ type: 'save_rows', record_ids: ['a', 'b', 'c'] }] },
    // A draft Play writes no records at all.
    { routine_id: 'p2', status: 'ok', started_at: '2026-11-23T09:00:00Z', step_log: [{ type: 'agent' }, { type: 'gmail' }] },
    // A run whose log is missing or malformed must not throw.
    { routine_id: 'p3', status: 'ok', started_at: '2026-11-23T10:00:00Z', step_log: null },
  ];
  const q = { select() { return q; }, eq() { return q; }, in() { return q; }, gte() { return q; }, order() { return q; }, limit: async () => ({ data: runs, error: null }) };
  const stats = await runStats({ from: () => q }, 'w1', ['p1', 'p2', 'p3'], Date.parse('2026-11-24T00:00:00Z'));
  assert.equal(stats.get('p1').records.size, 4, 'a, b, c, d - not 7, which is what summing the runs would say');
  assert.equal(stats.get('p1').runs_30d, 2);
  assert.equal(stats.get('p2').records.size, 0);
  assert.equal(stats.get('p3').records.size, 0);
});

// GET-1562: deleting isn't editing. A Play the agent made can be deleted from the app by whoever may edit it.
test('an agent-made Play can be deleted by its owner, never by a teammate or a viewer', async () => {
  const A = '00000000-0000-4000-8000-0000000000d1';
  const rows = new Map([[A, routine({ id: A, runtime: null, steps: [{ type: 'agent' }], visibility: 'personal', user_id: 'u1' })]]);
  const deleted = [];
  const fakeDb = {
    from: () => {
      const q = { _id: null, _del: false, select() { return q; }, delete() { q._del = true; return q; }, eq(col, v) { if (col === 'id') q._id = v; return q; },
        maybeSingle: async () => ({ data: rows.get(q._id) ?? null, error: null }),
        then(ok, bad) { if (q._del) deleted.push(q._id); return Promise.resolve({ data: null, error: null }).then(ok, bad); } };
      return q;
    },
  };
  const app = express();
  app.use((req, _res, next) => { req.workspaceId = 'w1'; req.internalUserId = req.headers['x-user']; req.workspaceRole = req.headers['x-role']; req.viewerScope = 'member'; next(); });
  app.use('/t', makeTeamWorkflowsRouter({ supabase: fakeDb, deps: fakeDeps() }));
  const srv = await new Promise((r) => { const s = app.listen(0, () => r(s)); });
  const del = (user, role = 'member') => fetch(`http://127.0.0.1:${srv.address().port}/t/${A}`, { method: 'DELETE', headers: { 'x-user': user, 'x-role': role } });
  try {
    assert.equal((await del('u2')).status, 404, 'a teammate: a personal Play of someone else is not even visible');
    assert.equal((await del('u1', 'viewer')).status, 403, 'a viewer');
    assert.deepEqual(deleted, []);
    assert.equal((await del('u1')).status, 200, 'its owner');
    assert.deepEqual(deleted, [A]);
  } finally { srv.close(); }
  const out = rowOut(routine({ runtime: null, steps: [{ type: 'agent' }], visibility: 'personal', user_id: 'u1' }), { viewer: { userId: 'u1', role: 'member' } });
  assert.deepEqual([out.can_edit, out.can_delete], [false, true], 'its steps stay the agent\'s; deleting is the person\'s');
});
