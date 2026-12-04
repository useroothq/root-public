// GET-901: posting to a PUBLIC channel the bot is not in joins it (conversations.join, when the install
// granted channels:join) and retries once; a private channel still needs /invite @Root. A post that
// fails on the connection itself is told once (the reporter), with the connection it failed on.
import test from 'node:test';
import assert from 'node:assert/strict';
import { postAutomationSlack, canJoin, channelReason } from '../src/lib/automationSlack.mjs';

/** A fake Slack: chat.postMessage answers from `posts` in turn; other methods from `methods`. */
function fakeSlack({ posts, methods = {} }) {
  const calls = [];
  return {
    calls,
    post: async (_token, body) => { calls.push(['chat.postMessage', body.channel]); return posts.shift() ?? { ok: false, error: 'unexpected' }; },
    api: async (_token, method, body) => { const m = method.split('?')[0]; calls.push([m, body?.channel ?? method.split('=')[1] ?? null]); return methods[m] ?? { ok: false, error: 'unknown_method' }; },
  };
}
const bot = (scope = 'chat:write,channels:read,channels:join') => async () => ({ botToken: 'xoxb-test', connectionId: 'conn-1', scope, verified: true });
const noTrouble = async () => ({ reported: false });

test('a public channel the bot is not in: join, retry once, posted', async () => {
  const s = fakeSlack({ posts: [{ ok: false, error: 'not_in_channel' }, { ok: true, channel: 'C0HARBOR1', ts: '9.1' }],
    methods: { 'conversations.info': { ok: true, channel: { id: 'C0HARBOR1', is_private: false, is_member: false } }, 'conversations.join': { ok: true, channel: { id: 'C0HARBOR1' } } } });
  const r = await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'Daily report', getBot: bot(), post: s.post, api: s.api, trouble: noTrouble });
  assert.deepEqual(r, { ok: true, channel: 'C0HARBOR1', ts: '9.1', joined: true });
  assert.deepEqual(s.calls, [['chat.postMessage', 'C0HARBOR1'], ['conversations.info', 'C0HARBOR1'], ['conversations.join', 'C0HARBOR1'], ['chat.postMessage', 'C0HARBOR1']]);
});

test('channels:join not granted: no join, the invite reason stays', async () => {
  const s = fakeSlack({ posts: [{ ok: false, error: 'not_in_channel' }], methods: { 'conversations.info': { ok: true, channel: { id: 'C0HARBOR1', is_private: false, is_member: false } } } });
  const r = await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'x', getBot: bot('chat:write,channels:read'), post: s.post, api: s.api, trouble: noTrouble });
  assert.deepEqual(r, { ok: false, reason: 'slack_not_in_channel' });
  assert.equal(s.calls.some(([m]) => m === 'conversations.join'), false);
  assert.equal(canJoin(null), false);
  assert.equal(canJoin('chat:write channels:join'), true);
});

test('a private channel (Slack cannot see it) is never joined: invite it', async () => {
  const s = fakeSlack({ posts: [{ ok: false, error: 'channel_not_found' }], methods: { 'conversations.info': { ok: false, error: 'channel_not_found' } } });
  const r = await postAutomationSlack({ workspaceId: 'ws', channelId: 'G0FERN001', text: 'x', getBot: bot(), post: s.post, api: s.api, trouble: noTrouble });
  assert.deepEqual(r, { ok: false, reason: 'slack_channel_not_found' });
  assert.deepEqual(s.calls.map(c => c[0]), ['chat.postMessage', 'conversations.info']);
  // One the bot can see as private but is not in: still /invite.
  const p = fakeSlack({ posts: [{ ok: false, error: 'not_in_channel' }], methods: { 'conversations.info': { ok: true, channel: { id: 'C0PRIV001', is_private: true, is_member: false } } } });
  assert.deepEqual(await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0PRIV001', text: 'x', getBot: bot(), post: p.post, api: p.api, trouble: noTrouble }), { ok: false, reason: 'slack_not_in_channel' });
  assert.equal(p.calls.some(([m]) => m === 'conversations.join'), false);
});

test('archived: not joined, said; a join Slack refuses keeps the invite reason; the retry is once', async () => {
  const a = fakeSlack({ posts: [{ ok: false, error: 'not_in_channel' }], methods: { 'conversations.info': { ok: true, channel: { id: 'C0OLD0001', is_archived: true, is_member: false } } } });
  assert.deepEqual(await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0OLD0001', text: 'x', getBot: bot(), post: a.post, api: a.api, trouble: noTrouble }), { ok: false, reason: 'slack_is_archived' });
  const refused = fakeSlack({ posts: [{ ok: false, error: 'not_in_channel' }], methods: { 'conversations.info': { ok: true, channel: { id: 'C0HARBOR1', is_member: false } }, 'conversations.join': { ok: false, error: 'missing_scope' } } });
  const seen = [];
  const r = await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'x', getBot: bot(), post: refused.post, api: refused.api, trouble: async (x) => { seen.push(x); return {}; } });
  assert.deepEqual(r, { ok: false, reason: 'slack_not_in_channel' });
  assert.equal(seen.length, 0, "the join's missing_scope is not the connection breaking");
  const twice = fakeSlack({ posts: [{ ok: false, error: 'not_in_channel' }, { ok: false, error: 'not_in_channel' }], methods: { 'conversations.info': { ok: true, channel: { id: 'C0HARBOR1', is_member: false } }, 'conversations.join': { ok: true } } });
  assert.deepEqual(await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'x', getBot: bot(), post: twice.post, api: twice.api, trouble: noTrouble }), { ok: false, reason: 'slack_not_in_channel' });
  assert.equal(twice.calls.filter(([m]) => m === 'chat.postMessage').length, 2);
  assert.equal(channelReason(null, 'not_in_channel'), 'slack_not_in_channel');
  assert.equal(channelReason({ is_member: true }, 'channel_not_found'), 'slack_channel_not_found');
});

test('connection failures are told once with the connection; channel failures are not', async () => {
  const seen = [];
  const trouble = async (x) => { seen.push(x); return { reported: true }; };
  for (const error of ['invalid_auth', 'account_inactive', 'token_revoked', 'not_authed', 'missing_scope']) {
    const s = fakeSlack({ posts: [{ ok: false, error }] });
    const r = await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'x', getBot: bot(), post: s.post, api: s.api, trouble });
    assert.equal(r.reason, `slack_${error}`);
  }
  assert.deepEqual(seen.map(x => [x.problem, x.error, x.connectionId, x.source]), ['invalid_auth', 'account_inactive', 'token_revoked', 'not_authed', 'missing_scope'].map(e => ['broken', e, 'conn-1', 'run']));
  // No connection at all.
  seen.length = 0;
  assert.deepEqual(await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'x', getBot: async () => null, trouble }), { ok: false, reason: 'slack_not_connected' });
  assert.deepEqual(seen.map(x => [x.problem, x.connectionId]), [['disconnected', null]]);
  // A channel problem is the channel's, not the connection's.
  seen.length = 0;
  const c = fakeSlack({ posts: [{ ok: false, error: 'channel_not_found' }], methods: { 'conversations.info': { ok: false } } });
  await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'x', getBot: bot(), post: c.post, api: c.api, trouble });
  assert.equal(seen.length, 0);
  // A reporter that throws never fails the post's answer.
  const boom = await postAutomationSlack({ workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'x', getBot: async () => null, trouble: async () => { throw new Error('x'); } });
  assert.deepEqual(boom, { ok: false, reason: 'slack_not_connected' });
});

test('a post that works on a connection marked broken marks it working again', async () => {
  const updates = [];
  const supabase = { from: (t) => ({ update: (row) => ({ eq: (_c, id) => { updates.push([t, row, id]); return Promise.resolve({ error: null }); } }) }) };
  const s = fakeSlack({ posts: [{ ok: true, channel: 'C0HARBOR1', ts: '1' }] });
  await postAutomationSlack({ supabase, workspaceId: 'ws', channelId: 'C0HARBOR1', text: 'x', getBot: async () => ({ botToken: 't', connectionId: 'conn-1', verified: false }), post: s.post, api: s.api, trouble: noTrouble });
  assert.deepEqual(updates, [['workflow_provider_connections', { is_verified: true }, 'conn-1']]);
});
