import { test } from 'node:test';
import assert from 'node:assert/strict';
import { configureSlackIngestion } from '../src/lib/slackIngestion.mjs';

const personId = '11111111-1111-4111-8111-111111111111';
function database({ internalEmail = 'morgan@seller.example', ownDomain = 'seller.example', internalFlag = false } = {}) {
  const writes = [];
  const tables = {
    workspace_members: [{ user_id: 'member', users: { name: 'Morgan', email: internalEmail } }],
    workflow_provider_connections: [], workspace_linkedin_connections: [],
    workspace_own_domains: [{ domain: ownDomain }],
    contacts: [{ id: personId, first_name: 'Dana', last_name: 'Reyes', email: 'dana@buyer.example', company_id: 'buyer' }],
    claims: [{ value: internalFlag }], slack_ingestion_sources: [],
  };
  return { writes, from(table) {
    let values;
    const response = single => ({ data: values ?? (single ? (tables[table]?.[0] ?? null) : (tables[table] ?? [])), error: null });
    const query = { then: resolve => Promise.resolve(response(false)).then(resolve) };
    for (const op of ['select', 'eq', 'is']) query[op] = () => query;
    query.maybeSingle = async () => response(true);
    query.single = async () => response(true);
    query.upsert = body => { writes.push([table, body]); values = { ...body, id: 'source' }; return query; };
    return query;
  } };
}
const bot = async () => ({ botToken: 'token', teamId: 'T1', scope: 'channels:read,channels:history', verified: true });
const api = async (_token, method) => method === 'conversations.info'
  ? { channel: { id: 'C1', is_member: true, is_private: false } }
  : { user: { id: 'U2', real_name: 'Dana', profile: { email: 'dana@buyer.example' } } };
const config = (db, extra = {}) => ({ db, workspaceId: 'workspace', userId: 'admin', channelId: 'C1',
  externalAuthors: { U2: personId }, shareWithWorkspace: true, getBot: bot, api, ...extra });

test('enabling a public channel requires explicit workspace-sharing consent', async () => {
  const db = database();
  await assert.rejects(configureSlackIngestion(config(db, { shareWithWorkspace: false })), /sharing_consent/);
  assert.equal(db.writes.length, 0);
});

test('only an existing external person can be mapped to a Slack author', async () => {
  const db = database({ internalFlag: true });
  await assert.rejects(configureSlackIngestion(config(db)), /not_found_or_internal/);
  assert.equal(db.writes.length, 0);
});

test('archived channels, DMs and missing bot membership cannot be enabled', async () => {
  for (const channel of [{ is_archived: true, is_member: true }, { is_im: true, is_member: true }, { is_private: false, is_member: false }]) {
    const db = database();
    await assert.rejects(configureSlackIngestion(config(db, { api: async () => ({ channel }) })), /channel_membership/);
    assert.equal(db.writes.length, 0);
  }
});

test('a team identity or own-domain employee cannot be declared an external author', async () => {
  for (const email of ['morgan@seller.example', 'unseated@seller.example']) {
    const db = database();
    await assert.rejects(configureSlackIngestion(config(db, { api: async (t, method, p) => method === 'users.info'
      ? { user: { profile: { email } } } : api(t, method, p) })), /not_external_human/);
    assert.equal(db.writes.length, 0);
  }
});

test('a mismatched email or bot cannot be mapped to a customer', async () => {
  for (const user of [{ profile: { email: 'another@buyer.example' } }, { is_bot: true }]) {
    const db = database();
    await assert.rejects(configureSlackIngestion(config(db, { api: async (t, method, p) => method === 'users.info'
      ? { user } : api(t, method, p) })), /mismatch|not_external_human/);
    assert.equal(db.writes.length, 0);
  }
});

test('old installations must reconnect to grant the ingestion scope', async () => {
  await assert.rejects(configureSlackIngestion(config(database(), { getBot: async () => ({ botToken: 'token', teamId: 'T1', scope: 'channels:read' }) })), /reconnect_required/);
});

test('explicit verified external mapping enables only the selected workspace/channel', async () => {
  const db = database();
  const out = await configureSlackIngestion(config(db));
  assert.equal(out.slack_team_id, 'T1');
  assert.equal(out.slack_channel_id, 'C1');
  assert.equal(out.workspace_id, 'workspace');
  assert.equal(out.enabled, true);
  assert.deepEqual(out.external_authors, { U2: personId });
  assert.equal(db.writes.length, 1);
});

test('an explicitly mapped Slack Connect customer can have a hidden email', async () => {
  const out = await configureSlackIngestion(config(database(), { api: async (t, method, p) => method === 'users.info'
    ? { user: { id: 'U2', team_id: 'T2', profile: {} } } : api(t, method, p) }));
  assert.equal(out.enabled, true);
});

test('setup preview validates the same mapping without enabling collection', async () => {
  const db = database();
  const out = await configureSlackIngestion(config(db, { preview: true }));
  assert.equal(out.mappedAuthors, 1);
  assert.equal(out.liveOnly, true);
  assert.equal(db.writes.length, 0);
  await assert.rejects(configureSlackIngestion(config(db, { preview: true, shareWithWorkspace: false })), /sharing_consent/);
  await assert.rejects(configureSlackIngestion(config(db, { preview: true, api: async (t, method, p) => method === 'users.info'
    ? { user: { is_bot: true } } : api(t, method, p) })), /not_external_human/);
});

const { discoverSlackIngestion } = await import('../src/lib/slackIngestion.mjs');
const discoveryBot = async () => ({ ...(await bot()), scope: 'channels:read,channels:history,groups:read,groups:history,users:read,users:read.email' });
test('discovery exposes missing grants without calling Slack or leaking credentials', async () => {
  const result = await discoverSlackIngestion({ db: database(), workspaceId: 'workspace', getBot: bot,
    api: async () => assert.fail('must not query Slack without grants') });
  assert.deepEqual(result.missingScopes, ['users:read', 'users:read.email']);
  assert.equal(JSON.stringify(result).includes('token'), false);
});
test('discovery lists only eligible public channels and preserves pagination', async () => {
  const result = await discoverSlackIngestion({ db: database(), workspaceId: 'workspace', cursor: 'next', getBot: discoveryBot,
    api: async (token, method, params) => {
      assert.equal(method, 'conversations.list');
      assert.equal(params.types, 'public_channel,private_channel');
      assert.equal(params.cursor, 'next');
      return { channels: [{ id: 'C1', name: 'customers', is_member: true }, { id: 'C2', name: 'general' },
        { id: 'C3', is_private: true, is_member: false }, { id: 'C4', is_archived: true }], response_metadata: { next_cursor: 'page2' } };
    } });
  assert.deepEqual(result.channels, [{ id: 'C1', name: 'customers', joined: true, private: false, missingScopes: [] }, { id: 'C2', name: 'general', joined: false, private: false, missingScopes: [] }]);
  assert.equal(result.nextCursor, 'page2');
});
test('participant discovery refuses DMs or unjoined channels before listing members', async () => {
  for (const channel of [{ is_im: true, is_member: true }, { is_member: false }, { is_member: true, is_archived: true }]) {
    await assert.rejects(discoverSlackIngestion({ db: database(), workspaceId: 'workspace', channelId: 'C1', getBot: discoveryBot,
      api: async (token, method) => { assert.equal(method, 'conversations.info'); return { channel }; } }), /membership_required/);
  }
});
test('participant discovery paginates and excludes bots without classifying humans as customers', async () => {
  const result = await discoverSlackIngestion({ db: database(), workspaceId: 'workspace', channelId: 'C1', cursor: 'page2', getBot: discoveryBot,
    api: async (token, method, params) => {
      if (method === 'conversations.info') return { channel: { is_member: true } };
      if (method === 'conversations.members') { assert.equal(params.cursor, 'page2'); return { members: ['U1', 'U2', 'U3'], response_metadata: { next_cursor: 'page3' } }; }
      return { user: params.user === 'U1' ? { is_bot: true } : params.user === 'U2' ? { deleted: true } : { real_name: 'Dana', profile: {} } };
    } });
  assert.deepEqual(result.members, [{ id: 'U3', name: 'Dana', email: null }]);
  assert.equal(result.nextCursor, 'page3');
});


test('private setup requires the private history bot grant and explicit sharing consent', async () => {
  const privateApi = async (t, method, p) => method === 'conversations.info'
    ? { channel: { id: 'G1', name: 'partner-test', is_private: true, is_member: true } } : api(t, method, p);
  const db = database();
  const input = config(db, { channelId: 'G1', api: privateApi });
  await assert.rejects(configureSlackIngestion(input), /reconnect_required/);
  assert.equal(db.writes.length, 0);
  const granted = { ...input, getBot: discoveryBot };
  await assert.rejects(configureSlackIngestion({ ...granted, shareWithWorkspace: false }), /sharing_consent/);
  const preview = await configureSlackIngestion({ ...granted, preview: true });
  assert.equal(preview.channel.private, true);
  assert.equal(db.writes.length, 0);
  const out = await configureSlackIngestion(granted);
  assert.equal(out.channel_visibility, 'private');
  assert.equal(out.slack_channel_id, 'G1');
});

test('joined private channels appear with missing history guidance without blocking public discovery', async () => {
  const result = await discoverSlackIngestion({ db: database(), workspaceId: 'workspace',
    getBot: async () => ({ ...(await discoveryBot()), scope: (await discoveryBot()).scope.replace(',groups:history', '') }),
    api: async () => ({ channels: [{ id: 'C1', name: 'general', is_member: true },
      { id: 'C2', name: 'partner-test', is_private: true, is_member: true }] }) });
  assert.deepEqual(result.privateMissingScopes, ['groups:history']);
  assert.equal(result.channels.length, 2);
  assert.deepEqual(result.channels[0].missingScopes, []);
  assert.deepEqual(result.channels[1].missingScopes, ['groups:history']);
  assert.equal(result.channels[1].private, true);
});

test('channel-only setup enables automatic identity handling without per-person mappings', async () => {
  const db = database();
  const out = await configureSlackIngestion(config(db, { externalAuthors: undefined }));
  assert.equal(out.identity_mode, 'auto');
  assert.deepEqual(out.external_authors, {});
  assert.equal(out.enabled, true);
  assert.equal(db.writes.length, 1);
});

test('automatic setup still enforces sharing and preview remains read-only', async () => {
  const db = database();
  await assert.rejects(configureSlackIngestion(config(db, { identityMode: 'auto', shareWithWorkspace: false })), /sharing_consent/);
  const out = await configureSlackIngestion(config(db, { identityMode: 'auto', preview: true }));
  assert.equal(out.identityMode, 'auto');
  assert.equal(db.writes.length, 0);
});
