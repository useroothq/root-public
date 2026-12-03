// System skills are for agents only (GET-1386): Artifacts > Skills lists the skills the team wrote, while
// an agent still finds every System skill over my_desk (the desk, find by topic, open by id).
//
// The routes run for real against a tiny PostgREST stand-in that serves the fixture's rows per table.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { teamSkillsOnly, systemSkills, fullText } from '../src/lib/systemSkills.mjs';

const WS = '11111111-1111-1111-1111-111111111111';
const createSkill = systemSkills().find(s => s.title === 'Create skill');
const ROWS = {
  workspace_members: [{ workspace_id: WS, user_id: 'op', role: 'admin', job_roles: [], job_role: null }],
  workspace_assignments: [
    { id: 'a1', workspace_id: WS, kind: 'skill', title: 'Discovery call prep', body: 'Read the account first.', status: 'active', target_user_id: null, target_role: null, created_by: 'op', updated_at: '2026-11-10', created_at: '2026-11-10' },
    // A System skill copied into the workspace and never changed: still a System skill.
    { id: 'a2', workspace_id: WS, kind: 'skill', title: 'Create skill', body: fullText(createSkill), status: 'active', target_user_id: null, target_role: null, created_by: 'op', updated_at: '2026-11-10', created_at: '2026-11-10' },
    // A copy the team changed is theirs.
    { id: 'a3', workspace_id: WS, kind: 'skill', title: 'Win/loss', body: 'Our own way: read the last three calls.', status: 'active', target_user_id: null, target_role: null, created_by: 'op', updated_at: '2026-11-10', created_at: '2026-11-10' },
  ],
  users: [{ id: 'op', name: 'Olive Owner', email: 'olive@harborline.example' }],
};

test('Artifacts > Skills hides System skills and unchanged copies; agents still get every System skill', async (t) => {
  const pg = http.createServer((req, res) => {
    const table = new URL(req.url, 'http://x').pathname.split('/').pop();
    const rows = ROWS[table] ?? [];
    const one = String(req.headers.accept ?? '').includes('vnd.pgrst.object');
    res.writeHead(200, { 'content-type': 'application/json', 'content-range': `0-${Math.max(rows.length - 1, 0)}/${rows.length}` });
    res.end(JSON.stringify(req.method === 'GET' ? (one ? rows[0] ?? null : rows) : one ? {} : []));
  });
  await new Promise(r => pg.listen(0, '127.0.0.1', r));
  process.env.SUPABASE_URL = `http://127.0.0.1:${pg.address().port}`;
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'service-role-test';
  const { default: express } = await import('express');
  const { deskV2Router, assignmentsV2Router } = await import('../src/routes/v2/desk.mjs');
  const app = express(); app.use(express.json());
  app.use((req, _res, next) => { Object.assign(req, { workspaceId: WS, viewerScope: 'admin', memberUserId: 'op' }); next(); });
  app.use('/desk', deskV2Router); app.use('/assignments', assignmentsV2Router);
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const get = (path) => fetch(`http://127.0.0.1:${server.address().port}${path}`).then(async r => ({ status: r.status, body: await r.json() }));
  t.after(() => { server.closeAllConnections?.(); server.close(); pg.closeAllConnections?.(); pg.close(); });

  // What the app lists: an operator's view and a member's.
  const op = await get('/assignments/skills?pins=1');
  assert.equal(op.status, 200, JSON.stringify(op.body));
  // The team's skills plus the general System skills (2026-11-17); never a GTM job skill like Objections.
  // The two Artifacts builders are not served while Artifacts is hidden (GET-1489).
  assert.deepEqual(op.body.skills.map(s => s.title).sort(), ['Classify and score accounts', 'Create skill', 'Discovery call prep', 'ICP review', 'Win/loss']);
  assert.ok(!op.body.skills.some(s => s.id === 'system:objections' || s.id === 'system:win-loss'));
  const lib = await get('/desk/library');
  assert.equal(lib.status, 200, JSON.stringify(lib.body));
  assert.deepEqual(lib.body.items.map(s => s.title).sort(), ['Classify and score accounts', 'Create skill', 'Discovery call prep', 'ICP review', 'Win/loss']);

  // What an agent gets: the desk lists the System skills and the GTM jobs; find by topic and open by id work.
  const desk = await get('/desk');
  assert.equal(desk.status, 200, JSON.stringify(desk.body));
  assert.ok(desk.body.skills.some(s => s.id === 'system:objections' && s.system));
  assert.ok(desk.body.jobs.some(j => j.id === 'system:objections'));
  const found = await get('/desk/find?topic=help%20me%20with%20objections');
  assert.equal(found.body.best.id, 'system:objections');
  const opened = await get('/desk/skills/system:objections');
  assert.equal(opened.body.title, 'Objections');
});

test('teamSkillsOnly: a System row never shows; a copy shows once the team changed it; a guideline of the same name stays', () => {
  const s = systemSkills();
  const objections = s.find(x => x.id === 'system:objections');
  const rows = [
    { id: 'system:objections', kind: 'skill', title: 'Objections', system: true, body: '' },
    { id: 'b1', kind: 'skill', title: 'objections ', body: objections.body },
    { id: 'b2', kind: 'skill', title: 'Objections', body: 'Ours.' },
    { id: 'b3', kind: 'pin', title: 'Objections', body: objections.body },
  ];
  assert.deepEqual(teamSkillsOnly(rows, s).map(r => r.id), ['b2', 'b3']);
});

test('teamSkillsOnly: the general System skills still show (create skill, scoring, ICP)', () => {
  const s = systemSkills();
  const rows = s.map(x => ({ id: x.id, kind: 'skill', title: x.title, system: true, body: x.body }));
  const shown = teamSkillsOnly(rows, s).map(r => r.id).sort();
  // The dashboard and report builders are hidden with Artifacts (GET-1489).
  assert.deepEqual(shown, ['system:build-icp', 'system:classify-and-score-accounts', 'system:create-skill']);
});
