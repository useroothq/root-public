// Cloud's /api/routines (Tasks) and retired RevBox jobs (GET-1763). A box job is an agent_routines
// row with revbox_id. RevBoxes are gone, so Tasks never lists one and everyone, its box's owner
// included, gets 404 on it: edit, delete, run now, mark a run seen. Ordinary routines are unchanged.
//
// Run: node --test apps/api/tests/routinesBoxJobs.test.mjs
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startFakePostgrest, serveApp, callJson } from './fakePostgrest.mjs';

const WS = 'ws-1';
const PRIVATE_JOB = '11111111-1111-4111-8111-111111111111';
const SHARED_JOB = '33333333-3333-4333-8333-333333333333';
const PLAIN = '22222222-2222-4222-8222-222222222222';
const PRIVATE_RUN = '55555555-5555-4555-8555-555555555555';
const PLAIN_RUN = '44444444-4444-4444-8444-444444444444';

let tables;
let caller = 'member-1';
const ran = [];
const seed = () => ({
  workspace_members: ['member-1', 'editor-1', 'viewer-1', 'owner-1'].map((u) => ({ workspace_id: WS, user_id: u, role: 'member' })),
  agent_routines: [
    { id: PRIVATE_JOB, workspace_id: WS, user_id: 'owner-1', revbox_id: 'box-1', name: 'Private box job', prompt: 'SECRET', trigger_kind: 'clock', frequency: 'daily', at_time: '08:00', enabled: true, created_at: '2026-10-01' },
    { id: SHARED_JOB, workspace_id: WS, user_id: 'someone', revbox_id: 'box-2', name: 'Shared box job', prompt: 'p', trigger_kind: 'clock', frequency: 'daily', at_time: '08:00', enabled: true, created_at: '2026-10-02' },
    { id: PLAIN, workspace_id: WS, user_id: 'member-1', revbox_id: null, name: 'Meeting brief', prompt: 'Brief me', trigger_kind: 'before_meeting', offset_minutes: 60, enabled: true, created_at: '2026-10-03' },
  ],
  agent_routine_runs: [
    { id: PRIVATE_RUN, workspace_id: WS, routine_id: PRIVATE_JOB, status: 'ok', started_at: '2026-10-10', seen_at: null },
    { id: PLAIN_RUN, workspace_id: WS, routine_id: PLAIN, status: 'ok', started_at: '2026-10-10', seen_at: null },
  ],
  revboxes: [
    { id: 'box-1', workspace_id: WS, owner_id: 'owner-1', shared: false },
    { id: 'box-2', workspace_id: WS, owner_id: 'someone', shared: true },
  ],
  revbox_members: [
    { workspace_id: WS, revbox_id: 'box-1', user_id: 'editor-1', role: 'editor' },
    { workspace_id: WS, revbox_id: 'box-1', user_id: 'viewer-1', role: 'viewer' },
  ],
});

let pg; let srv;
before(async () => {
  tables = seed();
  pg = await startFakePostgrest(() => tables);
  const { makeRoutinesRouter } = await import('../src/routes/api/routines.mjs');
  const app = express();
  app.use(express.json());
  const auth = (req, _res, next) => { req.internalUserId = caller; next(); };
  const run = async (routine) => { ran.push(routine.id); return { status: 'ok' }; };
  app.use('/api/routines', makeRoutinesRouter({ auth, run }));
  srv = await serveApp(app);
});
after(async () => { await srv?.close(); await pg?.close(); });
const call = (method, path, body) => callJson(srv.url, method, path, body);
const as = async (who, fn) => { caller = who; try { return await fn(); } finally { caller = 'member-1'; } };
const row = (id) => tables.agent_routines.find((r) => r.id === id);

test('Tasks lists ordinary routines only, for every member', async () => {
  for (const who of ['member-1', 'viewer-1', 'editor-1', 'owner-1']) {
    tables = seed();
    const out = await as(who, () => call('GET', `/api/routines?workspaceId=${WS}`));
    assert.equal(out.status, 200, out.text);
    assert.deepEqual(out.body.routines.map((r) => r.id), [PLAIN], who);
    assert.doesNotMatch(out.text, /SECRET/);
  }
});

test('everyone gets 404 on a box job: edit, delete, run now, mark a run seen', async () => {
  tables = seed(); ran.length = 0;
  const before = JSON.stringify(row(PRIVATE_JOB));
  for (const who of ['member-1', 'viewer-1', 'editor-1', 'owner-1']) {
    await as(who, async () => {
      for (const [method, path, body] of [
        ['PATCH', `/api/routines/${PRIVATE_JOB}`, { enabled: false }],
        ['PATCH', `/api/routines/${SHARED_JOB}`, { enabled: false }],
        ['DELETE', `/api/routines/${PRIVATE_JOB}`],
        ['POST', `/api/routines/${PRIVATE_JOB}/run`, {}],
        ['POST', `/api/routines/${SHARED_JOB}/run`, {}],
        ['POST', `/api/routines/runs/${PRIVATE_RUN}/seen`, {}],
      ]) {
        const r = await call(method, path, body);
        assert.equal(r.status, 404, `${who} ${method} ${path}: ${r.status} ${r.text}`);
      }
    });
  }
  assert.equal(JSON.stringify(row(PRIVATE_JOB)), before);
  assert.ok(row(SHARED_JOB));
  assert.equal(tables.agent_routine_runs.find((r) => r.id === PRIVATE_RUN).seen_at, null);
  assert.deepEqual(ran, []);
});

test('ordinary routines are unchanged: edit, run now, mark seen, delete', async () => {
  tables = seed(); ran.length = 0;
  await as('viewer-1', async () => {
    const p = await call('PATCH', `/api/routines/${PLAIN}`, { enabled: false });
    assert.equal(p.status, 200, p.text);
    assert.equal(row(PLAIN).enabled, false);
    const r = await call('POST', `/api/routines/${PLAIN}/run`, {});
    assert.equal(r.status, 200, r.text);
    const s = await call('POST', `/api/routines/runs/${PLAIN_RUN}/seen`, {});
    assert.equal(s.status, 204, s.text);
    const d = await call('DELETE', `/api/routines/${PLAIN}`);
    assert.equal(d.status, 204, d.text);
  });
  assert.deepEqual(ran, [PLAIN]);
  assert.equal(row(PLAIN), undefined);
});
