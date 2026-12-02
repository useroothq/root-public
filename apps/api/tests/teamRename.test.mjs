// Renaming the workspace (GET-1235). The name field in Settings › General saves to the team that
// owns the workspace. An owner or admin of a workspace on that team can rename it, even when they
// are not on the team's member list; anyone else is refused with a reason the app can show.
//
// Run: cd apps/api && node --test tests/teamRename.test.mjs

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { startFakePostgrest, serveApp } from './fakePostgrest.mjs';

const TEAM = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OTHER_TEAM = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const WS = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';

let tables;
const fresh = () => ({
  teams: [{ id: TEAM, name: 'Harborline Team' }, { id: OTHER_TEAM, name: 'Fernpoint Team' }],
  workspaces: [{ id: WS, name: 'Harborline', team_id: TEAM }, { id: OTHER_WS, name: 'Fernpoint', team_id: OTHER_TEAM }],
  users: [
    { id: 'founder-1', team_id: TEAM },
    { id: 'ws-owner', team_id: OTHER_TEAM },   // an operator: owner of WS, home team elsewhere
    { id: 'ws-admin', team_id: OTHER_TEAM },
    { id: 'ws-member', team_id: OTHER_TEAM },
    { id: 'outsider', team_id: OTHER_TEAM },
  ],
  team_members: [{ team_id: TEAM, user_id: 'founder-1', role: 'founder' }],
  workspace_members: [
    { workspace_id: WS, user_id: 'ws-owner', role: 'owner' },
    { workspace_id: WS, user_id: 'ws-admin', role: 'admin' },
    { workspace_id: WS, user_id: 'ws-member', role: 'member' },
    { workspace_id: OTHER_WS, user_id: 'outsider', role: 'owner' },
  ],
});

let pgrest, server;
const renamed = [];
before(async () => {
  tables = fresh();
  pgrest = await startFakePostgrest(() => tables);
  const { renameTeamHandler } = await import('../src/lib/teamRename.mjs');
  const app = express();
  app.use(express.json());
  app.patch('/api/teams/:teamId', renameTeamHandler({
    // Stand-in for verifySupabaseAuth + ensureUserAndTeam.
    resolveCaller: async (req) => {
      const id = req.get('x-user');
      return { userId: id, homeTeamId: tables.users.find((u) => u.id === id)?.team_id ?? null };
    },
    onRenamed: (req) => renamed.push(req.get('x-user')),
  }));
  server = await serveApp(app);
});
after(async () => { await server?.close(); await pgrest?.close(); });

const patch = (user, body, team = TEAM) => fetch(`${server.url}/api/teams/${team}`, {
  method: 'PATCH', headers: { 'Content-Type': 'application/json', 'x-user': user }, body: JSON.stringify(body),
}).then(async (r) => ({ status: r.status, body: await r.json().catch(() => null) }));

const teamName = (id = TEAM) => tables.teams.find((t) => t.id === id).name;

test('the team founder can rename it', async () => {
  tables = fresh();
  const r = await patch('founder-1', { name: '  Harborline Labs ' });
  assert.equal(r.status, 200);
  assert.equal(r.body.team.name, 'Harborline Labs');
  assert.equal(teamName(), 'Harborline Labs');
});

test('a workspace owner who is not on the team list can rename it (the bug)', async () => {
  tables = fresh();
  const r = await patch('ws-owner', { name: 'Harborline North' });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(teamName(), 'Harborline North');
  assert.ok(renamed.includes('ws-owner'), 'the caller\'s cached identity is dropped so /me shows the new name');
});

test('a workspace admin can rename it', async () => {
  tables = fresh();
  assert.equal((await patch('ws-admin', { name: 'Harborline South' })).status, 200);
  assert.equal(teamName(), 'Harborline South');
});

test('a plain member is refused with a reason, and nothing changes', async () => {
  tables = fresh();
  const r = await patch('ws-member', { name: 'Nope' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'not_workspace_admin');
  assert.ok(r.body.message);
  assert.equal(teamName(), 'Harborline Team');
});

test('an owner of a workspace on ANOTHER team is refused', async () => {
  tables = fresh();
  assert.equal((await patch('outsider', { name: 'Nope' })).status, 403);
  assert.equal(teamName(), 'Harborline Team');
});

test('an empty name is refused', async () => {
  tables = fresh();
  const r = await patch('founder-1', { name: '   ' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'name_required');
});

test('an over-long name is refused', async () => {
  tables = fresh();
  assert.equal((await patch('founder-1', { name: 'x'.repeat(121) })).status, 400);
});
