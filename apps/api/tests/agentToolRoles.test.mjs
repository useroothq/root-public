// The in-app agent holds to the role table (GET-1111): a member can't do in chat what /v2 refuses.
//
// Run: cd apps/api && node --test tests/agentToolRoles.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

process.env.SUPABASE_URL ??= 'http://fake-supabase.test';
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'x';

const { agentToolAction, can, AGENT_TOOL_ACTIONS } = await import('@useroothq/core');
const { executeTool } = await import('../src/lib/playgroundAgent.mjs');

const source = readFileSync(new URL('../src/lib/playgroundAgent.mjs', import.meta.url), 'utf8');
const seatDb = (role, error = null) => ({
  from() {
    const b = { select() { return b; }, eq() { return b; }, maybeSingle: async () => ({ data: role ? { role } : null, error }) };
    return b;
  },
});

test('every tool the agent can run is in the table', () => {
  const inner = source.slice(source.indexOf('async function executeToolInner'));
  const names = [...inner.matchAll(/^\s+case '([a-z_]+)':/gm)].map((m) => m[1]);
  assert.ok(names.length > 50);
  for (const name of names) assert.notEqual(agentToolAction(name), undefined, `${name} isn't classified`);
});

test('every rule the agent table names exists', () => {
  const owner = { kind: 'person', role: 'owner', capability: 'read_write' };
  for (const [tool, action] of Object.entries(AGENT_TOOL_ACTIONS)) assert.equal(can(owner, action), true, tool);
});

const refused = async (role, tool, error) => (await executeTool(seatDb(role, error), 'ws', tool, {}, { userId: 'u' })).error;

test('a member can\'t change how the team works, a viewer can\'t write at all', async () => {
  for (const tool of ['write_brain', 'set_workspace_stages', 'write_icp']) {
    assert.equal(await refused('member', tool), 'role_required', tool);
  }
  for (const tool of ['save_note', 'record', 'record_insight', 'remember_account', 'watch_account', 'run_play', 'verify', 'score']) {
    assert.equal(await refused('viewer', tool), 'role_required', tool);
  }
});

test('a member finishes their own seat onboarding, and a viewer too', async () => {
  const db = () => {
    const b = { select() { return b; }, update() { return b; }, eq() { return b; }, in() { return b; }, is() { return b; }, maybeSingle: async () => ({ data: { role: 'member' }, error: null }), then: (ok) => ok({ data: [], error: null }) };
    return { from: () => b };
  };
  for (const role of ['member', 'viewer']) {
    const out = await executeTool(seatDb(role), 'ws', 'complete_onboarding', {}, { userId: 'u', canOnboard: false });
    assert.equal(out.error, 'not_permitted', 'the handler decides, not the role table');
  }
  const out = await executeTool(db(), 'ws', 'complete_onboarding', {}, { userId: 'u', canOnboard: true, seatOnly: true });
  assert.equal(out.completed, true);
  assert.equal(out.scope, 'seat');
});

test('a member schedules and edits automations in chat, as POST /api/routines lets them', async () => {
  for (const tool of ['schedule_automation', 'update_automation']) {
    const out = await executeTool(seatDb('member'), 'ws', tool, {}, { userId: 'u' });
    assert.notEqual(out.error, 'role_required', tool);
  }
  assert.equal(await refused('viewer', 'schedule_automation'), 'role_required');
});

test('a turn with nobody behind it: trusted only when routine or Motion code says so', async () => {
  const none = seatDb(null);
  const passed = async (ctx) => {
    const out = await executeTool(none, 'ws', 'save_note', {}, ctx).catch(() => ({ ran: true }));
    return out.error !== 'role_required';
  };
  assert.equal(await passed({ systemTurn: true }), true, 'an ownerless routine or a Motion run nobody started');
  assert.equal(await passed({}), false, 'an unlinked Slack user');
  assert.equal(await passed({ userId: 'gone', systemTurn: false }), false, 'a routine whose owner left');
  assert.equal(await passed({ userId: 'gone', systemTurn: true }), false, 'a named person is never the system');
});

test('routine and Motion code set the flag, and only they do', () => {
  const read = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  assert.match(read('../src/lib/routineRunner.mjs'), /systemTurn: +!routine\.user_id/);
  assert.match(read('../src/lib/motion.mjs'), /ownerUserId: ctx\.userId \?\? null, systemTurn: !ctx\.userId/);
  for (const f of ['../src/routes/slackEvents.mjs', '../src/lib/slack.mjs']) assert.doesNotMatch(read(f), /systemTurn/, f);
  assert.equal(source.match(/runPlaygroundTurn\(\{[^}]*systemTurn/), null);
});

test('nobody named, a tool nobody listed, and a failed seat read are all refused', async () => {
  assert.equal((await executeTool(seatDb(null), 'ws', 'save_note', {}, {})).error, 'role_required');
  assert.equal(await refused('owner', 'made_up_tool'), 'tool_not_allowed');
  assert.equal(await refused('owner', 'save_note', { message: 'timeout' }), 'access_unavailable');
});
