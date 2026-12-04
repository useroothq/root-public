// Retired RevBox jobs (GET-1763; finding 1 on the Job Builder, GET-868): a RevBox job is an
// agent_routines row with revbox_id. RevBoxes are gone, so /api/automations, /v2/workflows and
// /v2/approvals never list it, read it, run it, edit it or delete it, nobody sees or acts on its runs,
// and Usage folds its credits into one line. Ordinary automations are unchanged.
//
// The routes run for real against a small in-memory PostgREST stand-in, through the real
// supabase-js client. Nothing here reaches a real database.
//
// Run: node --test apps/api/tests/automationsBoxJobs.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startFakePostgrest, serveApp, callJson } from './fakePostgrest.mjs';

const WS = 'ws-1';
const BOX_JOB = '11111111-1111-4111-8111-111111111111';
const PLAIN = '22222222-2222-4222-8222-222222222222';
const OTHER_BOX_JOB = '33333333-3333-4333-8333-333333333333';
const RUN = '44444444-4444-4444-8444-444444444444';
const OWNER = 'owner-1';

let tables;
// Who is calling /api/automations and /v2/approvals (member-1 unless a test says otherwise).
let caller = 'member-1';
const BOX_RUN = '55555555-5555-4555-8555-555555555555';
const SHARED_BOX_RUN = '66666666-6666-4666-8666-666666666666';
const PLAIN_WAITING = '77777777-7777-4777-8777-777777777777';
const waiting = (id, routine) => ({ id, workspace_id: WS, routine_id: routine, status: 'awaiting_approval', started_at: '2026-10-12', step_index: 0, document_id: null, step_log: [],
  state: { preview: { step: 'Step 1 · Approval', type: 'approval', rows: [['Output', routine === BOX_JOB ? 'SECRET box output' : 'plain output']] }, bundle: [], resume: { steps: [{ id: 'ap', type: 'approval', config: {} }], ctx: {} } } });
const seed = () => ({
  workspaces: [{ id: WS, team_id: 't1', open_account_visibility: true }],
  teams: [{ id: 't1', name: 'T' }],
  subscriptions: [],
  agent_routines: [
    { id: BOX_JOB, workspace_id: WS, user_id: OWNER, revbox_id: 'box-1', name: 'Box job', prompt: 'SECRET box prompt', trigger_kind: 'clock', enabled: true, steps: [{ id: 'a', type: 'agent', config: { prompt: 'SECRET box prompt' } }], draft: { name: 'x' }, version: 1, created_at: '2026-10-01' },
    { id: OTHER_BOX_JOB, workspace_id: WS, user_id: 'member-1', revbox_id: 'box-2', name: 'Box job 2', prompt: 'p', trigger_kind: 'deal_closed_won', enabled: true, steps: [], version: 1, created_at: '2026-10-02' },
    { id: PLAIN, workspace_id: WS, user_id: 'member-1', revbox_id: null, name: 'Plain', prompt: 'hello', trigger_kind: 'deal_closed_won', enabled: true, steps: [], draft: null, version: 1, created_at: '2026-10-03' },
  ],
  agent_routine_runs: [
    { id: RUN, workspace_id: WS, routine_id: PLAIN, status: 'ok', started_at: '2026-10-10' },
    waiting(BOX_RUN, BOX_JOB), waiting(SHARED_BOX_RUN, OTHER_BOX_JOB), waiting(PLAIN_WAITING, PLAIN),
  ],
  // box-1 is private (OWNER's, with an editor and a viewer); box-2 is shared with the team.
  revboxes: [
    { id: 'box-1', workspace_id: WS, owner_id: OWNER, shared: false, name: 'Private box', delivery: [], blocks: [] },
    { id: 'box-2', workspace_id: WS, owner_id: 'someone', shared: true, name: 'Shared box', delivery: [], blocks: [] },
  ],
  revbox_members: [
    { workspace_id: WS, revbox_id: 'box-1', user_id: 'editor-1', role: 'editor' },
    { workspace_id: WS, revbox_id: 'box-1', user_id: 'viewer-1', role: 'viewer' },
  ],
  workspace_members: ['member-1', 'editor-1', 'viewer-1', OWNER, 'someone'].map((u) => ({ workspace_id: WS, user_id: u, role: 'member' })),
  revbox_context: [],
  automation_versions: [{ routine_id: BOX_JOB, workspace_id: WS, version: 1, snapshot: { name: 'Box job', prompt: 'SECRET box prompt' } }],
});

before(async () => {
  tables = seed();
  pgrest = await startFakePostgrest(() => tables);
  const { automationsRouter } = await import('../src/routes/api/automations.mjs');
  const { workflowsV2Router } = await import('../src/routes/v2/workflows.mjs');
  const { approvalsV2Router } = await import('../src/routes/v2/approvals.mjs');
  // What hosted/index.mjs register() does at boot (GET-1763): box jobs are retired.
  const { registerRoutineAccess } = await import('../src/lib/routineAccess.mjs');
  const { retiredBoxJobsRule } = await import('../src/lib/retiredBoxJobs.mjs');
  registerRoutineAccess(retiredBoxJobsRule);
  const app = express();
  app.use(express.json());
  app.use('/api/automations', (req, _res, next) => { Object.assign(req, { workspaceId: WS, internalUserId: caller, viewerScope: 'admin' }); next(); }, automationsRouter);
  app.use('/v2/approvals', (req, _res, next) => { Object.assign(req, { workspaceId: WS, memberUserId: caller, viewerScope: 'member' }); next(); }, approvalsV2Router);
  // An admin key on /v2 (sees every workflow), and a member key under /v2m.
  app.use('/v2/workflows', (req, _res, next) => { Object.assign(req, { workspaceId: WS, memberUserId: 'member-1', viewerScope: 'admin' }); next(); }, workflowsV2Router);
  app.use('/v2m/workflows', (req, _res, next) => { Object.assign(req, { workspaceId: WS, memberUserId: 'member-1', viewerScope: 'member' }); next(); }, workflowsV2Router);
  server = await serveApp(app);
  baseUrl = server.url;
});
after(async () => {
  await server?.close();
  await pgrest?.close();
});

let server; let baseUrl; let pgrest;
const call = (method, path, body) => callJson(baseUrl, method, path, body);
const boxRow = () => tables.agent_routines.find((r) => r.id === BOX_JOB);

test('/api/automations lists ordinary automations only; the ladder still counts box jobs', async () => {
  tables = seed();
  const r = await call('GET', '/api/automations');
  assert.equal(r.status, 200, r.text);
  assert.deepEqual(r.body.automations.map((a) => a.id), [PLAIN]);
  assert.doesNotMatch(r.text, /SECRET box prompt/);
  assert.equal(r.body.used_shared, 3);   // the team's pool counts every shared row, box jobs included
});

test('/api/automations refuses every /:id route on a box job with 404 and changes nothing', async () => {
  tables = seed();
  const before = JSON.stringify(boxRow());
  for (const [method, path, body] of [
    ['PATCH', `/api/automations/${BOX_JOB}`, { enabled: false }],
    ['PATCH', `/api/automations/${BOX_JOB}`, { draft: { name: 'mine now' } }],
    ['PATCH', `/api/automations/${BOX_JOB}`, { name: 'renamed', prompt: 'leak the box', artifact: null }],
    ['POST', `/api/automations/${BOX_JOB}/publish`, {}],
    ['GET', `/api/automations/${BOX_JOB}/versions`],
    ['POST', `/api/automations/${BOX_JOB}/versions/1/restore`, {}],
    ['GET', `/api/automations/${BOX_JOB}/test-triggers`],
    ['POST', `/api/automations/${BOX_JOB}/test-run`, {}],
    ['POST', `/api/automations/${BOX_JOB}/test`, {}],
    ['DELETE', `/api/automations/${BOX_JOB}`],
  ]) {
    const r = await call(method, path, body);
    assert.equal(r.status, 404, `${method} ${path}: ${r.status} ${r.text}`);
    assert.doesNotMatch(r.text, /SECRET box prompt/, `${method} ${path}`);
  }
  assert.equal(JSON.stringify(boxRow()), before);
});

test('/api/automations still edits and deletes an ordinary automation', async () => {
  tables = seed();
  const p = await call('PATCH', `/api/automations/${PLAIN}`, { enabled: false });
  assert.equal(p.status, 200, p.text);
  assert.equal(p.body.enabled, false);
  const v = await call('GET', `/api/automations/${PLAIN}/versions`);
  assert.equal(v.status, 200, v.text);
  const d = await call('DELETE', `/api/automations/${PLAIN}`);
  assert.equal(d.status, 200, d.text);
  assert.equal(tables.agent_routines.some((r) => r.id === PLAIN), false);
  assert.ok(boxRow());
});

test('/v2/workflows lists ordinary workflows only, for an admin key and a member key', async () => {
  tables = seed();
  const a = await call('GET', '/v2/workflows');
  assert.equal(a.status, 200, a.text);
  assert.deepEqual(a.body.workflows.map((w) => w.id), [PLAIN]);
  const m = await call('GET', '/v2m/workflows');
  assert.equal(m.status, 200, m.text);
  assert.deepEqual(m.body.workflows.map((w) => w.id), [PLAIN]);   // member-1 owns OTHER_BOX_JOB too
});

test('/v2/workflows refuses every /:id route on a box job with 404 and changes nothing', async () => {
  tables = seed();
  const before = JSON.stringify(boxRow());
  for (const prefix of ['/v2/workflows', '/v2m/workflows']) {
    for (const id of [BOX_JOB, OTHER_BOX_JOB]) {
      for (const [method, suffix, body] of [
        ['GET', ''], ['GET', '/versions'], ['GET', '/runs'],
        ['PATCH', '', { enabled: false }], ['POST', '/duplicate', {}], ['POST', '/run', {}], ['DELETE', ''],
      ]) {
        const r = await call(method, `${prefix}/${id}${suffix}`, body);
        assert.equal(r.status, 404, `${method} ${prefix}/${id}${suffix}: ${r.status} ${r.text}`);
        assert.equal(r.body?.error, 'workflow_not_found');
      }
    }
  }
  assert.equal(JSON.stringify(boxRow()), before);
  assert.equal(tables.agent_routines.length, 3);   // no duplicate was made
});

test('/v2/workflows still reads, edits and deletes an ordinary workflow', async () => {
  tables = seed();
  const g = await call('GET', `/v2/workflows/${PLAIN}`);
  assert.equal(g.status, 200, g.text);
  assert.equal(g.body.workflow.id, PLAIN);
  const p = await call('PATCH', `/v2/workflows/${PLAIN}`, { enabled: false });
  assert.equal(p.status, 200, p.text);
  const d = await call('DELETE', `/v2/workflows/${PLAIN}`);
  assert.equal(d.status, 200, d.text);
  assert.deepEqual(d.body, { deleted: true, id: PLAIN });
});

// ── Box-job runs and approvals (lead follow-up on finding 1) ─────────────────────

const runIds = (body) => body.runs.map((r) => r.id).sort();
const approvalIds = (body) => body.approvals.map((a) => a.run_id).sort();

test('nobody sees a box job\'s run, in History, Approvals or by id, or acts on one: not even its box\'s owner', async () => {
  for (const who of ['member-1', 'viewer-1', 'editor-1', OWNER]) {
    tables = seed(); caller = who;
    try {
      const h = await call('GET', '/api/automations/runs');
      assert.equal(h.status, 200, h.text);
      assert.deepEqual(runIds(h.body), [RUN, PLAIN_WAITING].sort(), who);
      assert.equal(h.body.stats.runs, 2);   // the stats leave them out too
      const a = await call('GET', '/api/automations/approvals');
      assert.equal(a.status, 200, a.text);
      assert.deepEqual(approvalIds(a.body), [PLAIN_WAITING], who);
      assert.doesNotMatch(a.text, /SECRET box output/);
      const v2 = await call('GET', '/v2/approvals');
      assert.deepEqual(approvalIds(v2.body), [PLAIN_WAITING], who);
      for (const run of [BOX_RUN, SHARED_BOX_RUN]) {
        for (const [method, path] of [
          ['GET', `/api/automations/runs/${run}`],
          ['POST', `/api/automations/runs/${run}/send-email`],
          ['POST', `/api/automations/approvals/${run}/choices`],
          ['POST', `/api/automations/approvals/${run}/approve`],
          ['POST', `/api/automations/approvals/${run}/reject`],
          ['POST', `/v2/approvals/${run}/approve`],
          ['POST', `/v2/approvals/${run}/reject`],
        ]) {
          const r = await call(method, path, method === 'POST' ? {} : undefined);
          assert.equal(r.status, 404, `${who} ${method} ${path}: ${r.status} ${r.text}`);
          assert.doesNotMatch(r.text, /SECRET box output/);
        }
      }
      assert.equal(tables.agent_routine_runs.find((r) => r.id === BOX_RUN).status, 'awaiting_approval');
    } finally { caller = 'member-1'; }
  }
});

test('ordinary runs and approvals are unchanged for any member', async () => {
  tables = seed(); caller = 'viewer-1';
  try {
    const one = await call('GET', `/api/automations/runs/${RUN}`);
    assert.equal(one.status, 200, one.text);
    const rej = await call('POST', `/api/automations/approvals/${PLAIN_WAITING}/reject`, {});
    assert.equal(rej.status, 200, rej.text);
    assert.equal(tables.agent_routine_runs.find((r) => r.id === PLAIN_WAITING).status, 'rejected');
    const missing = await call('GET', '/api/automations/runs/88888888-8888-4888-8888-888888888888');
    assert.equal(missing.status, 404);
  } finally { caller = 'member-1'; }
});

// ── Usage (lead follow-up): GET /api/automations/credits ─────────────────────────

test('credits: box jobs are one "Retired RevBox jobs" line for everyone, and the total is unchanged', async () => {
  const now = new Date().toISOString();
  const usage = (runId, usd) => ({ workspace_id: WS, request_id: `automation-run:${runId}:step:1`, cost_usd: usd, occurred_at: now });
  const withUsage = () => {
    const t = seed();
    const OTHER_PRIVATE_RUN = '99999999-9999-4999-8999-999999999999';
    t.agent_routines.push({ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', workspace_id: WS, user_id: OWNER, revbox_id: 'box-1', name: 'Second private job', steps: [], created_at: '2026-10-04' });
    t.agent_routine_runs.push({ id: OTHER_PRIVATE_RUN, workspace_id: WS, routine_id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', status: 'ok', started_at: '2026-10-11' });
    // Usage at list price (GET-1446): $0.012 → $0.06, $0.02 → $0.10, $0.005 → $0.025, $0.03 → $0.15.
    t.llm_usage = [usage(BOX_RUN, 0.012), usage(OTHER_PRIVATE_RUN, 0.02), usage(SHARED_BOX_RUN, 0.005), usage(RUN, 0.03)];
    return t;
  };
  const total = (body) => body.automations.reduce((n, a) => n + a.credits, 0);

  for (const who of ['member-1', 'viewer-1', OWNER]) {
    tables = withUsage(); caller = who;
    try {
      const out = await call('GET', '/api/automations/credits');
      assert.equal(out.status, 200, out.text);
      assert.doesNotMatch(out.text, /"Box job|Second private job/);
      const retired = out.body.automations.filter((a) => a.name === 'Retired RevBox jobs');
      assert.equal(retired.length, 1, who);
      assert.equal(retired[0].routine_id, null); assert.equal(retired[0].runs, null); assert.equal(retired[0].private, true);
      assert.ok(Math.abs(retired[0].credits - (0.06 + 0.1 + 0.025)) < 1e-9, String(retired[0].credits));
      assert.ok(out.body.automations.some((a) => a.routine_id === PLAIN && a.credits === 0.15));
      assert.ok(Math.abs(total(out.body) - (0.06 + 0.1 + 0.025 + 0.15)) < 1e-9);
    } finally { caller = 'member-1'; }
  }
});
