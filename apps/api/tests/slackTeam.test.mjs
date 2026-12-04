// The connected Slack workspace for a Slack destination (GET-872): /api/slack/targets
// returns `team: { id, name, icon }` from team.info with the bot token.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { slackTargets } from '../src/lib/automationSlack.mjs';

const getBot = async () => ({ botToken: 'xoxb-test', teamId: 'T1' });

test('targets carry the Slack workspace name and icon', async () => {
  const api = async (_t, method) => method === 'team.info'
    ? { ok: true, team: { id: 'T1', name: 'Acme', icon: { image_88: 'https://x/88.png', image_default: false } } }
    : method.startsWith('conversations.list') ? { ok: true, channels: [{ id: 'C1', name: 'general', is_member: true }] } : { ok: true, members: [] };
  const out = await slackTargets({ supabase: null, workspaceId: 'ws', api, getBot });
  assert.deepEqual(out.team, { id: 'T1', name: 'Acme', icon: 'https://x/88.png' });
  assert.equal(out.channels.length, 1);
});

test('a default icon is not shown, and team.info failing keeps the id', async () => {
  const dflt = async (_t, m) => m === 'team.info' ? { ok: true, team: { id: 'T1', name: 'Acme', icon: { image_88: 'd.png', image_default: true } } } : { ok: true, channels: [], members: [] };
  assert.equal((await slackTargets({ supabase: null, workspaceId: 'ws', api: dflt, getBot })).team.icon, null);
  const down = async (_t, m) => m === 'team.info' ? { ok: false, error: 'missing_scope' } : { ok: true, channels: [], members: [] };
  assert.deepEqual((await slackTargets({ supabase: null, workspaceId: 'ws', api: down, getBot })).team, { id: 'T1', name: null, icon: null });
  assert.deepEqual(await slackTargets({ supabase: null, workspaceId: 'ws', api: down, getBot: async () => null }), { connected: false, team: null, channels: [], people: [] });
});
