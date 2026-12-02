// /v2/rev-plays (GET-1087): Workflows for agents. The routes run for real against the in-memory
// PostgREST stand-in; nothing reaches a real database.
//
// Run: node --test apps/api/tests/v2RevPlays.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { revPlayTemplateById } from '@useroothq/core';
import { startFakePostgrest, serveApp, callJson } from './fakePostgrest.mjs';
import { customRefusal, flowFromTemplate, parseTo, revPlayLimitBody, templateView, connectionWarnings, updateProblem, runOutput } from '../src/routes/v2/revPlays.mjs';

const WS = 'ws-1';
const row = (i, over = {}) => ({ id: `00000000-0000-4000-8000-00000000000${i}`, workspace_id: WS, user_id: 'other', revbox_id: null, name: `Play ${i}`, trigger_kind: 'deal_closed_won', enabled: true, steps: [], version: 1, created_at: `2026-10-0${i}`, ...over });
const seed = (planId = 'api', rows = [], open = true) => ({
  workspaces: [{ id: WS, team_id: 't1', open_account_visibility: open }],
  teams: [{ id: 't1', name: 'T' }],
  subscriptions: [{ team_id: 't1', plan_id: planId, status: 'active' }],
  agent_routines: rows, agent_routine_runs: [],
  workspace_members: [], workflow_provider_connections: [], workflow_providers: [], crm_sync_configs: [],
});

let tables, pgrest, server;
let key;   // who is calling
const MEMBER = { memberUserId: 'member-1', viewerScope: 'member', internalUserId: 'member-1', noContent: false };
const ADMIN = { memberUserId: 'admin-1', viewerScope: 'admin', noContent: false };
const WORKSPACE_KEY = { memberUserId: null, viewerScope: 'admin', noContent: true };

before(async () => {
  tables = seed();
  pgrest = await startFakePostgrest(() => tables);
  const { revPlaysV2Router } = await import('../src/routes/v2/revPlays.mjs');
  const app = express();
  app.use(express.json());
  app.use('/v2/rev-plays', (req, _res, next) => { Object.assign(req, { workspaceId: WS, ...key }); next(); }, revPlaysV2Router);
  server = await serveApp(app);
});
after(async () => { await server?.close(); await pgrest?.close(); });
const call = (method, path, body) => callJson(server.url, method, `/v2/rev-plays${path}`, body);
const given = (t, k = MEMBER) => { tables = t; key = k; };

test('templates say what this plan can create, and what covers the rest', async () => {
  given(seed());
  const { body, status } = await call('GET', '/templates');
  assert.equal(status, 200);
  const by = Object.fromEntries(body.templates.map(t => [t.id, t]));
  assert.equal(by.account_handoff.available, true);
  assert.equal(by.account_handoff.needs_to, true);
  // The API plan runs no defaults, so one with a live trigger is its to have.
  assert.equal(by.sales_follow_up.available, true);
  assert.deepEqual(by.sales_follow_up.needs, ['notetaker', 'gmail']);
  // A trigger nothing fires is refused with the webhook that does cover it.
  assert.equal(by.stale_deal.available, false);
  assert.equal(by.stale_deal.webhook_event, 'deal.stalled');
  const custom = templateView(revPlayTemplateById('sales_follow_up'), { apiTier: false });
  assert.equal(custom.available, false);
  assert.match(custom.why_not, /already runs/);
});

test('a member key creates from a template as that member', async () => {
  given(seed());
  const { status, body } = await call('POST', '/', { template: 'account_handoff', to: 'Ida@harborline.example, sam@harborline.example' });
  assert.equal(status, 201, JSON.stringify(body));
  const saved = tables.agent_routines[0];
  assert.equal(saved.user_id, 'member-1');
  assert.equal(saved.name, 'Account handoff');
  assert.equal(saved.trigger_kind, 'deal_closed_won');
  // Created OFF (GET-1530): tested and seen first, turned on only when the person says so.
  assert.equal(saved.enabled, false);
  const email = saved.steps.find(s => s.type === 'email');
  assert.equal(email.config.to, 'ida@harborline.example');
  assert.equal(email.config.cc, 'sam@harborline.example');
  assert.equal(body.rev_play.steps.length, 2);
});

test('a follow-up on the API plan saves its words, and drafts without an approval nobody can see', async () => {
  given(seed());
  const { status, body } = await call('POST', '/', { template: 'sales_follow_up' });
  assert.equal(status, 201, JSON.stringify(body));
  const saved = tables.agent_routines[0];
  assert.deepEqual(saved.steps.map(s => s.type), ['agent', 'gmail']);
  assert.match(saved.prompt, /Draft the follow-up email/);
  assert.match(body.warnings.join(' '), /notetaker/);
  assert.match(body.warnings.join(' '), /Gmail/);
});

test('an emailed template needs a real recipient', async () => {
  given(seed());
  for (const to of [undefined, '', 'not an address']) {
    const r = await call('POST', '/', { template: 'weekly_insights', to });
    assert.equal(r.status, 400);
    assert.equal(r.body.error, 'to_required');
  }
  assert.equal(tables.agent_routines.length, 0);
});

test('custom: the same shape as a workflow, refused when it could never deliver', async () => {
  given(seed());
  const ok = await call('POST', '/', { name: 'Won to my stack', description: 'Every won deal, handed to our own stack.', trigger: { type: 'deal_closed_won' }, steps: [{ type: 'agent', action: 'deal_handoff' }, { type: 'webhook', url: 'https://hooks.harborline.example/won' }] });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(tables.agent_routines[0].user_id, 'member-1');
  assert.match(tables.agent_routines[0].prompt, /handoff/);
  const notLive = await call('POST', '/', { trigger: { type: 'deal_stalled' }, steps: [{ type: 'agent', prompt: 'x' }] });
  assert.equal(notLive.status, 409);
  assert.equal(notLive.body.webhook_event, 'deal.stalled');
  const slack = await call('POST', '/', { description: 'Every won deal, posted to Slack.', trigger: { type: 'deal_closed_won' }, steps: [{ type: 'agent', prompt: 'x' }, { type: 'slack', channel: '#wins' }] });
  // Slack delivery is on the API tier (GET-1087). Refused only where Slack does not exist: self-host.
  assert.equal(slack.status, 201);
  assert.equal(customRefusal({ when: 'deal_closed_won', steps: [{ type: 'slack' }] }, { slack: false }).body.error, 'slack_not_in_plan');
  const nowhere = await call('POST', '/', { trigger: { type: 'clock', frequency: 'daily' }, steps: [{ type: 'agent', prompt: 'x' }] });
  assert.equal(nowhere.body.error, 'needs_delivery');
  const meeting = await call('POST', '/', { trigger: { type: 'before_meeting' }, steps: [{ type: 'agent', prompt: 'x' }, { type: 'webhook', url: 'https://a.example' }] });
  assert.equal(meeting.body.error, 'trigger_not_available');
  assert.equal(tables.agent_routines.length, 2);
});

test('a member can\'t point a personal workflow at a company document (GET-1132)', async () => {
  given(seed());
  const r = await call('POST', '/', { trigger: { type: 'deal_closed_lost' }, steps: [{ type: 'agent', prompt: 'x' }, { type: 'document', document_id: 'f1' }] });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'document_needs_shared');
  assert.equal(tables.agent_routines.length, 0);
});

test('template or custom, not both; unknown fields and templates are named', async () => {
  given(seed());
  assert.equal((await call('POST', '/', { template: 'expansion', trigger: { type: 'clock' } })).body.error, 'template_or_custom');
  assert.equal((await call('POST', '/', {})).body.error, 'template_or_custom');
  assert.equal((await call('POST', '/', { colour: 'red' })).body.error, 'unknown_field');
  assert.equal((await call('POST', '/', { template: 'nope' })).status, 404);
});

test('no limit on a level (GET-1445); a workspace with no plan keeps none, and says so', async () => {
  const five = [1, 2, 3, 4, 5].map(i => row(i, { enabled: false, user_id: 'member-1', visibility: 'personal' }));
  given(seed('level_1', five));
  assert.equal((await call('POST', '/', { template: 'sales_follow_up', enabled: false })).status, 201);
  assert.equal(tables.agent_routines.length, 6);

  given(seed('free'));
  const none = await call('POST', '/', { template: 'sales_follow_up' });
  assert.equal(none.status, 402);
  assert.equal(none.body.error, 'automation_limit_reached');
  assert.equal(none.body.limit, 0);
});

test('a key with no person is refused; a closed workspace takes a member\'s personal play', async () => {
  given(seed(), WORKSPACE_KEY);
  for (const [m, p, b] of [['GET', '/'], ['POST', '/', { template: 'sales_follow_up' }], ['PATCH', `/${row(1).id}`, { enabled: false }], ['POST', `/${row(1).id}/test`, {}]]) {
    const r = await call(m, p, b);
    assert.equal(r.status, 400, `${m} ${p}`);
    assert.equal(r.body.error, 'member_required');
  }
  given(seed('api', [], false));
  assert.equal((await call('POST', '/', { template: 'sales_follow_up' })).status, 201);
  given(seed('api', [], false), ADMIN);
  assert.equal((await call('POST', '/', { template: 'sales_follow_up' })).status, 201);
});

test('a member lists and switches their own; a teammate\'s is not there; a shared one is read-only', async () => {
  const mine = row(1, { user_id: 'member-1', visibility: 'personal' }), theirs = row(2, { visibility: 'personal' }), team = row(3);
  given(seed('api', [mine, theirs, team]));
  const list = await call('GET', '/');
  assert.deepEqual(list.body.rev_plays.map(p => p.id), [mine.id, team.id]);
  assert.equal(list.body.limit, null);
  assert.equal(list.body.used, 1);
  assert.equal(list.body.used_shared, 1);
  assert.equal(list.body.plan, 'Level 1');
  assert.equal(list.body.rev_plays[1].can_edit, false);
  assert.equal((await call('PATCH', `/${theirs.id}`, { enabled: false })).status, 404);
  assert.equal((await call('PATCH', `/${team.id}`, { enabled: false })).status, 403);
  const off = await call('PATCH', `/${mine.id}`, { enabled: false });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.rev_play.enabled, false);
  // A rename is an update (GET-1370); a field it does not take is still named.
  assert.equal((await call('PATCH', `/${mine.id}`, { name: 'x' })).status, 200);
  assert.equal((await call('PATCH', `/${mine.id}`, { colour: 'red' })).body.error, 'unknown_field');
  key = ADMIN;
  assert.deepEqual((await call('GET', '/')).body.rev_plays.map(p => p.id), [team.id]);
});

test('delete frees the slot; someone else\'s is not there to delete', async () => {
  const mine = row(1, { user_id: MEMBER.memberUserId, enabled: false, visibility: 'personal' });
  const rest = [2, 3, 4, 5].map(i => row(i, { user_id: MEMBER.memberUserId, visibility: 'personal' }));
  const hidden = row(6, { user_id: 'other', visibility: 'personal' });
  given(seed('api', [mine, ...rest, hidden]));
  assert.equal((await call('DELETE', `/${hidden.id}`)).status, 404);
  const gone = await call('DELETE', `/${mine.id}`);
  assert.equal(gone.status, 200);
  assert.deepEqual(gone.body, { deleted: true, id: mine.id });
  assert.equal(tables.agent_routines.some(r => r.id === mine.id), false);
  assert.equal(tables.agent_routines.length, 5);
  given(seed('api', tables.agent_routines), WORKSPACE_KEY);
  assert.equal((await call('DELETE', `/${rest[0].id}`)).status, 400, 'a key with no person');
});

test('a test on a play with nothing to run on says so', async () => {
  const mine = row(1, { user_id: 'member-1', visibility: 'personal', trigger_kind: 'call_ended', steps: [{ id: 'a', type: 'agent', config: { prompt: 'x' } }] });
  given(seed('api', [mine]));
  const r = await call('POST', `/${mine.id}/test`, {});
  assert.equal(r.status, 409, JSON.stringify(r.body));
  assert.equal(r.body.error, 'no_trigger');
});

test('pure pieces', () => {
  assert.deepEqual(parseTo('a@b.example; c@d.example'), { to: 'a@b.example', cc: 'c@d.example' });
  assert.equal(parseTo('a@b.example, nope'), null);
  // On Workspace an Approval before a HubSpot write stays; only a bare draft loses it, and only on the API plan.
  const crm = flowFromTemplate(revPlayTemplateById('crm_sync_back'), { apiTier: true }).flow;
  assert.ok(crm.steps.some(s => s.type === 'approval'));
  assert.equal(revPlayLimitBody('api', 0).message, 'Workflows need an active plan.');
  assert.equal(customRefusal({ when: 'clock', steps: [{ type: 'agent' }, { type: 'gmail' }] }, { slack: false }), null);
  assert.deepEqual(connectionWarnings({ when: 'deal_closed_won', steps: [{ type: 'hubspot' }] }, ['hubspot']), []);
});

// ── GET-1370: get and update, from the agent ────────────────────────────────

const flowRow = (over = {}) => row(1, {
  user_id: 'member-1', visibility: 'personal', trigger_kind: 'deal_closed_won', trigger_config: {},
  steps: [{ id: 'a', type: 'agent', config: { mode: 'write', prompt: 'Sum it up' } }, { id: 'b', type: 'webhook', config: { url: 'https://hooks.harborline.example/won' } }],
  ...over,
});

test('get: the whole workflow, and its last runs with where their output landed', async () => {
  const mine = flowRow();
  const t = seed('api', [mine]);
  t.agent_routine_runs = [
    { id: 'r1', routine_id: mine.id, workspace_id: WS, status: 'ok', started_at: '2026-11-15T08:00:00Z', finished_at: null, error: null, document_id: 'd1', version: 2, state: {},
      step_log: [
        { step: 1, type: 'agent', name: 'Agent', status: 'ok', detail: 'Wrote "Targets"', document_id: 'd1' },
        { step: 2, type: 'save_rows', name: 'Save rows', status: 'ok', detail: 'Saved 2 rows to Target accounts', table: 'target_account', table_label: 'Target accounts', count: 2, record_ids: ['e1', 'e2'] },
        { step: 3, type: 'document', name: 'Wiki', status: 'ok', detail: 'Added to Playbook', file_id: 'f1', file_title: 'Playbook' },
      ] },
    { id: 'r0', routine_id: mine.id, workspace_id: WS, status: 'error', started_at: '2026-11-14T08:00:00Z', error: 'Step 2 · Webhook: failed', step_log: [], state: { test: true } },
    { id: 'rx', routine_id: 'someone-else', workspace_id: WS, status: 'ok', started_at: '2026-11-16T08:00:00Z', step_log: [] },
  ];
  given(t);
  const r = await call('GET', `/${mine.id}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.rev_play.trigger.type, 'deal_closed_won');
  assert.deepEqual(r.body.rev_play.steps.map(s => s.type), ['agent', 'webhook']);
  assert.equal(r.body.rev_play.version, 1);
  assert.deepEqual(r.body.recent_runs.map(x => x.id), ['r1', 'r0']);
  const [last, failed] = r.body.recent_runs;
  assert.deepEqual(last.output.write_ups, ['d1']);
  assert.deepEqual(last.output.pages, [{ step: 3, file_id: 'f1', title: 'Playbook' }]);
  assert.deepEqual(last.output.rows, [{ step: 2, table: 'target_account', table_label: 'Target accounts', count: 2, record_ids: ['e1', 'e2'], held: false }]);
  assert.match(last.output.summary, /Saved 2 rows to Target accounts/);
  assert.equal(failed.test, true);
  assert.equal(failed.error, 'Step 2 · Webhook: failed');
  // Someone else's personal workflow is not there.
  given(seed('api', [flowRow({ user_id: 'other' })]));
  assert.equal((await call('GET', `/${mine.id}`)).status, 404);
});

test('update: a new schedule, steps and name, checked as a create is, and who changed it kept', async () => {
  const mine = flowRow();
  given(seed('api', [mine]));
  const r = await call('PATCH', `/${mine.id}`, {
    name: ' Monday targets ',
    trigger: { type: 'clock', frequency: 'weekly', at: '7:30', timezone: 'Europe/Berlin', day_of_week: 'monday' },
    steps: [{ id: 'find', type: 'agent', prompt: 'List 10 target accounts as JSON' }, { type: 'save_rows', table: 'Target accounts', rows: '{{steps.find.output}}' }],
  });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const saved = tables.agent_routines[0];
  assert.equal(saved.name, 'Monday targets');
  assert.equal(saved.trigger_kind, 'clock');
  assert.equal(saved.frequency, 'weekly');
  assert.equal(saved.at_time, '07:30');
  assert.equal(saved.timezone, 'Europe/Berlin');
  assert.equal(saved.day_of_week, 1);
  assert.equal(saved.next_run_at, null);
  assert.equal(saved.edited_by, 'member-1');
  assert.deepEqual(saved.steps.map(s => s.type), ['agent', 'save_rows']);
  assert.equal(saved.steps[1].config.table, 'Target accounts');
  assert.match(saved.prompt, /target accounts/);
  assert.deepEqual(r.body.rev_play.trigger, { type: 'clock', frequency: 'weekly', at: '07:30', timezone: 'Europe/Berlin', day_of_week: 1 });

  // Only the trigger: the steps stay.
  const t2 = await call('PATCH', `/${mine.id}`, { trigger: { type: 'clock', frequency: 'daily', at: '06:00' } });
  assert.equal(t2.status, 200, JSON.stringify(t2.body));
  assert.deepEqual(tables.agent_routines[0].steps.map(s => s.type), ['agent', 'save_rows']);
  assert.equal(tables.agent_routines[0].at_time, '06:00');

  // Switching it off is not a content change.
  tables.agent_routines[0].edited_by = null;
  assert.equal((await call('PATCH', `/${mine.id}`, { enabled: false })).status, 200);
  assert.equal(tables.agent_routines[0].edited_by, null);
});

test('update: refused in words when it could never deliver, and nothing written', async () => {
  const mine = flowRow();
  given(seed('api', [mine]));
  const before = JSON.stringify(tables.agent_routines[0]);
  const notLive = await call('PATCH', `/${mine.id}`, { trigger: { type: 'deal_stalled' } });
  assert.equal(notLive.status, 409);
  assert.equal(notLive.body.error, 'trigger_not_live');
  const nowhere = await call('PATCH', `/${mine.id}`, { trigger: { type: 'clock', frequency: 'daily', at: '08:00' }, steps: [{ type: 'agent', prompt: 'x' }] });
  assert.equal(nowhere.body.error, 'needs_delivery');
  const badTime = await call('PATCH', `/${mine.id}`, { trigger: { type: 'clock', frequency: 'daily', at: '25:00' } });
  assert.equal(badTime.status, 400);
  assert.equal(badTime.body.error, 'invalid_workflow');
  assert.match(badTime.body.detail, /HH:MM/);
  const badZone = await call('PATCH', `/${mine.id}`, { trigger: { type: 'clock', at: '08:00', timezone: 'Mars/Olympus' } });
  assert.match(badZone.body.detail, /IANA/);
  const unknownStep = await call('PATCH', `/${mine.id}`, { steps: [{ type: 'teleport' }] });
  assert.equal(unknownStep.status, 400);
  const doc = await call('PATCH', `/${mine.id}`, { steps: [{ type: 'agent', prompt: 'x' }, { type: 'document', document_id: 'f1' }] });
  assert.equal(doc.body.error, 'document_needs_shared');
  assert.equal((await call('PATCH', `/${mine.id}`, {})).body.error, 'nothing_to_change');
  assert.equal((await call('PATCH', `/${mine.id}`, { name: '  ' })).body.error, 'invalid_name');
  assert.equal(JSON.stringify(tables.agent_routines[0]), before);
  // A shared one is read-only to a member.
  given(seed('api', [flowRow({ user_id: 'other', visibility: 'shared' })]));
  assert.equal((await call('PATCH', `/${mine.id}`, { name: 'Mine now' })).status, 403);
});

test('update and run output: pure pieces', () => {
  assert.equal(updateProblem({ colour: 'x' }).error, 'unknown_field');
  assert.equal(updateProblem({ description: 'Every won deal, handed over.' }), null, 'a description can change (GET-1473)');
  assert.equal(updateProblem({ steps: 'agent' }).error, 'invalid_steps');
  assert.equal(updateProblem({ trigger: 'clock' }).error, 'trigger_required');
  assert.equal(updateProblem({ enabled: 'yes' }).error, 'invalid_enabled');
  assert.equal(updateProblem({ name: 'A', enabled: true }), null);
  assert.deepEqual(runOutput({ document_id: 'd0', step_log: null }), { summary: null, write_ups: ['d0'], pages: [], rows: [], dashboards: [] });
  const held = runOutput({ step_log: [{ step: 2, type: 'save_rows', status: 'held', detail: 'Would save 3 rows to Leads', held: true, table: 'lead', table_label: 'Leads', count: 3, record_ids: [] }] });
  assert.equal(held.rows[0].held, true);
  assert.equal(held.rows[0].count, 3);
});

test('the docs an agent reads cover every step and every live trigger, and each example is valid (GET-1370)', async () => {
  const { STEP_DESCRIPTIONS, TRIGGER_DOCS } = await import('../src/routes/v2/workflows.mjs');
  const { STEP_TYPES, INTERNAL_STEP_TYPES, checkFlow, clockSchedule } = await import('../src/lib/flows.mjs');
  const { LIVE_TRIGGERS } = await import('../src/routes/api/automations.mjs');
  for (const t of STEP_TYPES) if (!INTERNAL_STEP_TYPES.has(t)) assert.ok(STEP_DESCRIPTIONS[t], `step ${t} has a description`);
  assert.match(STEP_DESCRIPTIONS.save_rows, /steps\.<id>\.count/);
  for (const k of LIVE_TRIGGERS) {
    if (k === 'before_meeting') continue;
    const doc = TRIGGER_DOCS[k];
    assert.ok(doc?.example, `trigger ${k} has an example`);
    assert.equal(doc.example.type, k);
    const { type, ...config } = doc.example;
    const checked = checkFlow({ when: type, steps: [{ id: 'a', type: 'agent', config: { prompt: 'x' } }, { id: 'b', type: 'webhook', config: { url: 'https://a.example' } }], trigger_config: config });
    assert.equal(checked.ok, true, `${k}: ${checked.message ?? ''}`);
  }
  assert.equal(clockSchedule({ frequency: 'hourly' }).error.includes('frequency'), true);
  assert.deepEqual(clockSchedule({ frequency: '', at: '', timezone: '' }).tc, {});
});

test('a Play is created off, and on only when asked (GET-1530)', async () => {
  given(seed());
  assert.equal((await call('POST', '/', { template: 'account_handoff', to: 'ida@harborline.example' })).status, 201);
  assert.equal(tables.agent_routines[0].enabled, false, 'off by default');
  given(seed());
  assert.equal((await call('POST', '/', { template: 'account_handoff', to: 'ida@harborline.example', enabled: true })).status, 201);
  assert.equal(tables.agent_routines[0].enabled, true, 'on when the person asked for it');
});

test('start runs a run-once Play for real, and refuses any other trigger (GET-1530)', async () => {
  // A Play on a trigger runs on its trigger; start would make it run on something it never heard.
  given(seed('api', [row(1, { user_id: 'member-1', trigger_kind: 'deal_closed_won', visibility: 'personal' })]));
  const r = await call('POST', '/00000000-0000-4000-8000-000000000001/start', {});
  assert.equal(r.status, 409);
  assert.equal(r.body.error, 'not_run_once');
});
