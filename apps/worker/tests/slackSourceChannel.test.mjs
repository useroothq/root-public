import { test } from 'node:test';
import assert from 'node:assert/strict';


test('worker refuses visibility changes, missing private grants and lost membership', async () => {
  const { assertSlackSourceChannel } = await import('../src/workers/slackIngestion.mjs');
  const channel = { is_private: true, is_member: true };
  assert.throws(() => assertSlackSourceChannel({ source: {}, channel, scope: 'groups:history' }), /visibility_changed/);
  assert.throws(() => assertSlackSourceChannel({ source: { channel_visibility: 'private' }, channel, scope: 'channels:history' }), /reconnect_required/);
  assert.throws(() => assertSlackSourceChannel({ source: { channel_visibility: 'private' }, channel: { ...channel, is_member: false }, scope: 'groups:history' }), /membership_required/);
  assert.doesNotThrow(() => assertSlackSourceChannel({ source: { channel_visibility: 'private' }, channel, scope: 'groups:history' }));
  assert.doesNotThrow(() => assertSlackSourceChannel({ source: {}, channel: { is_member: true }, scope: 'channels:history' }));
});

test('automatic sources resolve arriving authors and pass preview read-only mode through', async () => {
  const { resolveSlackAuthors } = await import('../src/workers/slackIngestion.mjs');
  const query = { then: r => Promise.resolve({ data: [], error: null }).then(r) };
  for (const op of ['select', 'eq', 'is']) query[op] = () => query;
  const db = { from: () => query };
  const seen = [];
  const out = await resolveSlackAuthors({ db, source: { workspace_id: 'workspace', slack_team_id: 'T1', identity_mode: 'auto' },
    messages: [{ author_id: 'U1' }, { author_id: 'U1' }, { author_id: 'U2' }], token: 'test', dryRun: true,
    api: async (token, method, p) => ({ user: { id: p.user } }),
    identityContext: async () => ({ internalEmails: new Set(), ownDomains: new Set() }),
    identity: async args => { seen.push(args); return args.user.id === 'U1'
      ? { side: 'external', contactId: 'person', companyId: 'company', name: 'Dana' }
      : { side: 'unknown', reason: 'email_hidden' }; },
  });
  assert.equal(seen.length, 2);
  assert.ok(seen.every(s => s.dryRun === true && s.workspaceId === 'workspace' && s.teamId === 'T1'));
  assert.equal(out.get('U1').contactId, 'person'); assert.equal(out.has('U2'), false);
});

test('persisting an automatic match does not change the conversation fingerprint or trigger another read', async () => {
  const { resolveSlackAuthors } = await import('../src/workers/slackIngestion.mjs');
  const { prepareSlackConversation } = await import('../src/signals/slack.mjs');
  const q = { then: fn => Promise.resolve({ data: [], error: null }).then(fn) };
  for (const op of ['select', 'eq', 'is']) q[op] = () => q;
  const source = { workspace_id: 'workspace', slack_team_id: 'T1', slack_channel_id: 'C1', identity_mode: 'auto' };
  const messages = [{ id: 'm1', author_id: 'U1', body: 'SSO is blocking approval.', slack_ts: '1700000000.000001', event_version: '1700000000.000001', conversation_id: 'thread' }];
  const fingerprints = [];
  for (const reason of ['created_from_work_email', 'slack_identifier']) {
    const authors = await resolveSlackAuthors({ db: { from: () => q }, source, messages, token: 'test',
      api: async () => ({ user: { id: 'U1' } }), identityContext: async () => ({}),
      identity: async () => ({ side: 'external', contactId: 'person', companyId: 'company', name: 'Dana Reyes', reason }),
    });
    fingerprints.push(prepareSlackConversation({ source, messages, authors }).fingerprint);
  }
  assert.equal(fingerprints[0], fingerprints[1]);
});

test('mentions resolve without becoming authored evidence or blocking ingestion', async () => {
  const { resolveSlackAuthors } = await import('../src/workers/slackIngestion.mjs');
  const { prepareSlackConversation } = await import('../src/signals/slack.mjs');
  const q = { then: fn => Promise.resolve({ data: [], error: null }).then(fn) };
  for (const op of ['select', 'eq', 'is']) q[op] = () => q;
  const source = { workspace_id: 'workspace', slack_team_id: 'T1', identity_mode: 'auto' };
  const messages = [{ id: 'm1', author_id: 'U1', body: 'Please invite <@U2> and <@U3>.', slack_ts: '1700000000.000001' }];
  const authors = await resolveSlackAuthors({ db: { from: () => q }, source, messages, token: 'test', dryRun: true,
    api: async (_, __, { user }) => { if (user === 'U3') throw new Error('slack_user_not_found'); return { user: { id: user } }; },
    identityContext: async () => ({}), identity: async ({ user }) => ({ side: 'external', name: user.id === 'U1' ? 'Dana' : 'Morgan', contactId: user.id }),
  });
  assert.equal(authors.get('U2').name, 'Morgan');
  const prepared = prepareSlackConversation({ source, messages, authors });
  assert.equal(prepared.external.length, 1);
  assert.equal(prepared.external[0].contactId, 'U1');
  assert.equal(prepared.transcript, 'Dana: Please invite <@U2> and <@U3>.');
});
