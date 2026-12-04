// A teammate's own Slack DMs (GET-985): only customer DMs are read, from 30 days before they
// connected, resumed where the inbox left off, and every source belongs to its member.
import { test } from 'node:test';
import assert from 'node:assert/strict';

// The key is read when the module loads, so it is set before the modules are imported.
process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
const { encrypt } = await import('../src/utils/encryption.mjs');
const { syncPersonalConnection, dmStartsAt, needsIdentityCheck, BACKFILL_DAYS } = await import('../src/workers/slackPersonalDms.mjs');
const { slackSourceToken } = await import('../src/workers/slackIngestion.mjs');

const DAY = 86_400_000;
const NOW = Date.parse('2026-10-21T12:00:00Z');
const CONNECTED = '2026-10-21T10:00:00Z';

// A table-map fake with just the chains the reader uses.
function database({ resolutions = [], sources = [], messages = [] } = {}) {
  const tables = { slack_identity_resolutions: resolutions, slack_ingestion_sources: sources, slack_ingestion_messages: messages };
  const rpcs = [];
  const db = {
    rpcs, tables,
    from(table) {
      const rows = tables[table] ?? [];
      const f = [];
      let order = null, lim = null, upserted = null;
      const q = {
        select() { return q; },
        eq(col, v) { f.push(r => r[col] === v); return q; },
        order(col, { ascending = true } = {}) { order = { col, ascending }; return q; },
        limit(n) { lim = n; return q; },
        update(patch) { q._patch = patch; return q; },
        upsert(row) { upserted = { id: `source-${rows.length + 1}`, ...row }; rows.push(upserted); return q; },
        single() { return Promise.resolve({ data: upserted, error: null }); },
        then(res, rej) {
          if (q._patch) { for (const r of rows.filter(r => f.every(fn => fn(r)))) Object.assign(r, q._patch); return Promise.resolve({ data: null, error: null }).then(res, rej); }
          let data = rows.filter(r => f.every(fn => fn(r)));
          if (order) data = [...data].sort((a, b) => (a[order.col] > b[order.col] ? 1 : -1) * (order.ascending ? 1 : -1));
          if (lim != null) data = data.slice(0, lim);
          return Promise.resolve({ data, error: null }).then(res, rej);
        },
      };
      return q;
    },
    rpc(name, args) {
      rpcs.push({ name, args });
      tables.slack_ingestion_messages.push({ source_id: args.p_source_id, slack_ts: args.p_ts, body: args.p_body, event_version: args.p_version });
      return Promise.resolve({ error: null });
    },
  };
  return db;
}

const connection = () => ({ id: 'conn-1', workspace_id: 'ws', owner_user_id: 'member-1',
  encrypted_credentials: { user_token: encrypt('xoxp-member'), slack_team_id: 'T1', slack_user_id: 'UME', connected_at: CONNECTED } });

// Harborline's world: Rowan is a customer, Theo a teammate, Quinn someone the resolver can't place.
const PEOPLE = { UROWAN: 'external', UTHEO: 'internal', UQUINN: 'unknown' };
function slack(history = {}) {
  const calls = [];
  const api = async (token, method, params) => {
    calls.push({ token, method, params });
    if (method === 'conversations.list') return { channels: [
      { id: 'DROWAN', user: 'UROWAN' }, { id: 'DTHEO', user: 'UTHEO' }, { id: 'DQUINN', user: 'UQUINN' },
      { id: 'DSELF', user: 'UME' }, { id: 'DBOT', user: 'USLACKBOT' },
    ] };
    if (method === 'users.info') return { user: { id: params.user } };
    if (method === 'conversations.history') return { messages: history[params.channel] ?? [] };
    if (method === 'conversations.replies') return { messages: history[`${params.channel}:${params.ts}`] ?? [] };
    throw new Error(`unexpected ${method}`);
  };
  return { api, calls };
}
const identity = async ({ user }) => PEOPLE[user.id] === 'external'
  ? { side: 'external', contactId: `person-${user.id}` } : { side: PEOPLE[user.id] };
const ts = (iso) => (Date.parse(iso) / 1000).toFixed(6);

test('only the customer DM gets a source and its messages; teammates, strangers, self and Slackbot stay in Slack', async () => {
  const db = database();
  const { api, calls } = slack({ DROWAN: [{ ts: ts('2026-10-20T09:00:00Z'), user: 'UROWAN', text: 'Can you set up a call with our CEO?' }],
    DTHEO: [{ ts: ts('2026-10-20T09:00:00Z'), user: 'UTHEO', text: 'internal chatter' }] });
  const out = await syncPersonalConnection({ db, connection: connection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.deepEqual(out, { dms: 3, customers: 1, stored: 1 });
  assert.deepEqual(db.tables.slack_ingestion_sources.map(s => s.slack_channel_id), ['DROWAN']);
  const source = db.tables.slack_ingestion_sources[0];
  assert.equal(source.channel_visibility, 'dm');
  assert.equal(source.owner_user_id, 'member-1');
  assert.equal(source.connection_id, 'conn-1');
  assert.equal(source.identity_mode, 'auto');
  assert.deepEqual(calls.filter(c => c.method === 'conversations.history').map(c => c.params.channel), ['DROWAN']);
  assert.ok(calls.every(c => c.token === 'xoxp-member'), "read with the member's own token");
  assert.ok(!calls.some(c => c.method === 'users.info' && ['UME', 'USLACKBOT'].includes(c.params.user)));
  assert.equal(db.rpcs[0].args.p_body, 'Can you set up a call with our CEO?');
});

test('history starts 30 days before they connected, then resumes after the newest stored message', async () => {
  assert.equal(BACKFILL_DAYS, 30);
  assert.equal(dmStartsAt(connection(), NOW), new Date(Date.parse(CONNECTED) - 30 * DAY).toISOString());
  const db = database({ resolutions: [{ workspace_id: 'ws', slack_team_id: 'T1', slack_user_id: 'UROWAN', status: 'external', entity_id: 'person-UROWAN', checked_at: CONNECTED }] });
  const { api, calls } = slack();
  await syncPersonalConnection({ db, connection: connection(), api, now: NOW, identity, identityContext: async () => ({}) });
  const first = calls.find(c => c.method === 'conversations.history');
  assert.equal(first.params.oldest, (Date.parse(dmStartsAt(connection(), NOW)) / 1000).toFixed(6));
  assert.ok(!calls.some(c => c.method === 'users.info' && c.params.user === 'UROWAN'), 'a placed customer is not looked up again');
  // A month-old newest message: resume right after it.
  const monthOld = ts('2026-09-25T00:00:00Z');
  db.tables.slack_ingestion_messages.push({ source_id: db.tables.slack_ingestion_sources[0].id, slack_ts: monthOld });
  calls.length = 0;
  await syncPersonalConnection({ db, connection: connection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.equal(calls.find(c => c.method === 'conversations.history').params.oldest, monthOld);
  // A recent one: re-read the last two days, so an edit or a new thread reply is seen.
  db.tables.slack_ingestion_messages.push({ source_id: db.tables.slack_ingestion_sources[0].id, slack_ts: ts('2026-10-21T11:00:00Z') });
  calls.length = 0;
  await syncPersonalConnection({ db, connection: connection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.equal(calls.find(c => c.method === 'conversations.history').params.oldest, ((NOW - 2 * DAY) / 1000).toFixed(6));
  assert.equal(db.tables.slack_ingestion_sources.length, 1, 'the source is reused, not duplicated');
});

test('an edit is a newer version of the same message; bots and joins are not conversation; nothing older than the start', async () => {
  const db = database();
  const start = Date.parse(dmStartsAt(connection(), NOW));
  const { api } = slack({ DROWAN: [
    { ts: ts('2026-10-20T09:00:00Z'), user: 'UROWAN', text: 'Edited words', edited: { ts: ts('2026-10-20T09:05:00Z') } },
    { ts: ts('2026-10-20T09:10:00Z'), bot_id: 'B1', text: 'bot post' },
    { ts: ts('2026-10-20T09:11:00Z'), subtype: 'channel_join', user: 'UROWAN', text: 'joined' },
    { ts: (start / 1000 - 60).toFixed(6), user: 'UROWAN', text: 'too old' },
  ] });
  await syncPersonalConnection({ db, connection: connection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.deepEqual(db.rpcs.map(r => r.args.p_body), ['Edited words']);
  assert.equal(db.rpcs[0].args.p_version, ts('2026-10-20T09:05:00Z'));
});

test('a source never changes hands', async () => {
  const db = database({ sources: [{ id: 'theirs', workspace_id: 'ws', slack_team_id: 'T1', slack_channel_id: 'DROWAN', channel_visibility: 'dm',
    owner_user_id: 'member-2', connection_id: 'conn-2', enabled: true, enabled_at: CONNECTED }] });
  const { api, calls } = slack({ DROWAN: [{ ts: ts('2026-10-21T11:00:00Z'), user: 'UROWAN', text: 'x' }] });
  await syncPersonalConnection({ db, connection: connection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.equal(db.rpcs.length, 0);
  assert.ok(!calls.some(c => c.method === 'conversations.history'));
});

test('identity is rechecked weekly for a teammate, daily for someone unplaced, and never for a placed customer', () => {
  const at = (days) => new Date(NOW - days * DAY).toISOString();
  assert.equal(needsIdentityCheck(null, NOW), true);
  assert.equal(needsIdentityCheck({ status: 'external', entityId: 'p' }, NOW), false);
  assert.equal(needsIdentityCheck({ status: 'internal', checkedAt: at(3) }, NOW), false);
  assert.equal(needsIdentityCheck({ status: 'internal', checkedAt: at(8) }, NOW), true);
  assert.equal(needsIdentityCheck({ status: 'unknown', checkedAt: at(0.5) }, NOW), false);
  assert.equal(needsIdentityCheck({ status: 'unknown', checkedAt: at(2) }, NOW), true);
});

test("a DM source is read only with its owner's connection, and only while the DM is still theirs", async () => {
  const source = { workspace_id: 'ws', slack_team_id: 'T1', slack_channel_id: 'DROWAN', channel_visibility: 'dm', owner_user_id: 'member-1', connection_id: 'conn-1' };
  const api = async (_t, method, params) => ({ channel: { id: params.channel, is_im: true } });
  assert.deepEqual(await slackSourceToken({ db: {}, source, api, personal: async () => [connection()] }), { token: 'xoxp-member', group: false });
  await assert.rejects(slackSourceToken({ db: {}, source, api, personal: async () => [{ ...connection(), owner_user_id: 'member-2' }] }), /slack_personal_connection_unavailable/);
  await assert.rejects(slackSourceToken({ db: {}, source, api, personal: async () => [] }), /slack_personal_connection_unavailable/);
  await assert.rejects(slackSourceToken({ db: {}, source, api: async () => ({ channel: { is_im: false } }), personal: async () => [connection()] }), /slack_dm_unavailable/);
});

test('a thread that moved is opened, its replies stored in the thread, and its root moved into it', async () => {
  const root = ts('2026-10-21T09:00:00Z');
  const db = database({ messages: [] });
  const { api, calls } = slack({
    DROWAN: [{ ts: root, thread_ts: root, reply_count: 1, latest_reply: ts('2026-10-21T09:30:00Z'), user: 'UROWAN', text: 'Root question' }],
    [`DROWAN:${root}`]: [{ ts: root, thread_ts: root, user: 'UROWAN', text: 'Root question' }, { ts: ts('2026-10-21T09:30:00Z'), thread_ts: root, user: 'UROWAN', text: 'And a follow-up' }],
  });
  await syncPersonalConnection({ db, connection: connection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.ok(calls.some(c => c.method === 'conversations.replies' && c.params.ts === root));
  assert.deepEqual(db.rpcs.map(r => [r.args.p_body, r.args.p_conversation_id]), [['Root question', root], ['And a follow-up', root]]);
});

// Group DMs (GET-1012): a member added to a group with customers is read through their own token,
// once the connection has the group-DM scopes. Slack can't add a bot to an existing group DM.
const GROUP_SCOPE = 'im:history,im:read,mpim:history,mpim:read,users:read,users:read.email';
const groupConnection = (over = {}) => {
  const c = connection();
  return { ...c, ...over, encrypted_credentials: { ...c.encrypted_credentials, scope: GROUP_SCOPE, ...(over.encrypted_credentials ?? {}) } };
};
function groupSlack(history = {}) {
  const calls = [];
  const api = async (token, method, params) => {
    calls.push({ token, method, params });
    if (method === 'conversations.list') return { channels: [
      { id: 'DROWAN', is_im: true, user: 'UROWAN' },
      // A group with a customer, one with only teammates and a stranger, and an archived one.
      { id: 'GCUSTOMER', is_mpim: true }, { id: 'GTEAM', is_mpim: true }, { id: 'GOLD', is_mpim: true, is_archived: true },
    ].filter(c => String(params.types).split(',').includes(c.is_mpim ? 'mpim' : 'im')) };
    if (method === 'conversations.members') return { members: { GCUSTOMER: ['UME', 'UTHEO', 'UROWAN'], GTEAM: ['UME', 'UTHEO', 'UQUINN', 'USLACKBOT'] }[params.channel] ?? [] };
    if (method === 'users.info') return { user: { id: params.user } };
    if (method === 'conversations.history') return { messages: history[params.channel] ?? [] };
    throw new Error(`unexpected ${method}`);
  };
  return { api, calls };
}

test('a group DM with a customer in it is read as the member\'s own; a group of teammates and strangers stays in Slack', async () => {
  const db = database();
  const { api, calls } = groupSlack({ GCUSTOMER: [{ ts: ts('2026-10-21T09:00:00Z'), user: 'UROWAN', text: 'Can you three get us a demo?' }],
    GTEAM: [{ ts: ts('2026-10-21T09:00:00Z'), user: 'UTHEO', text: 'internal' }] });
  const out = await syncPersonalConnection({ db, connection: groupConnection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.equal(calls.find(c => c.method === 'conversations.list').params.types, 'im,mpim');
  assert.deepEqual(db.tables.slack_ingestion_sources.map(s => s.slack_channel_id).sort(), ['DROWAN', 'GCUSTOMER']);
  const group = db.tables.slack_ingestion_sources.find(s => s.slack_channel_id === 'GCUSTOMER');
  assert.equal(group.channel_visibility, 'dm', 'private like a DM: facts shared, words only for the member');
  assert.equal(group.owner_user_id, 'member-1');
  assert.deepEqual(calls.filter(c => c.method === 'conversations.history').map(c => c.params.channel).sort(), ['DROWAN', 'GCUSTOMER']);
  assert.ok(!calls.some(c => c.method === 'users.info' && ['UME', 'USLACKBOT'].includes(c.params.user)));
  assert.ok(!calls.some(c => c.method === 'conversations.members' && c.params.channel === 'GOLD'), 'archived groups are not opened');
  assert.equal(calls.filter(c => c.method === 'users.info' && c.params.user === 'UROWAN').length, 1, 'a person in a DM and a group is looked up once');
  assert.deepEqual(db.rpcs.map(r => r.args.p_body), ['Can you three get us a demo?']);
  assert.deepEqual(out, { dms: 3, customers: 2, stored: 1 });
});

test('a connection made before group DMs reads 1:1 DMs only until the member reconnects', async () => {
  const db = database();
  const { api, calls } = groupSlack({ GCUSTOMER: [{ ts: ts('2026-10-21T09:00:00Z'), user: 'UROWAN', text: 'x' }] });
  await syncPersonalConnection({ db, connection: groupConnection({ encrypted_credentials: { scope: 'im:history,im:read,users:read,users:read.email' } }),
    api, now: NOW, identity, identityContext: async () => ({}) });
  assert.equal(calls.find(c => c.method === 'conversations.list').params.types, 'im');
  assert.deepEqual(db.tables.slack_ingestion_sources.map(s => s.slack_channel_id), ['DROWAN']);
});

test('two teammates in the same group DM: the first one\'s source reads it, the second does not read it again', async () => {
  const db = database({ sources: [{ id: 'theirs', workspace_id: 'ws', slack_team_id: 'T1', slack_channel_id: 'GCUSTOMER', channel_visibility: 'dm',
    owner_user_id: 'member-2', connection_id: 'conn-2', enabled: true, enabled_at: CONNECTED }] });
  const { api, calls } = groupSlack({ GCUSTOMER: [{ ts: ts('2026-10-21T11:00:00Z'), user: 'UROWAN', text: 'x' }] });
  await syncPersonalConnection({ db, connection: groupConnection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.ok(!calls.some(c => c.method === 'conversations.history' && c.params.channel === 'GCUSTOMER'));
  assert.equal(db.tables.slack_ingestion_sources.find(s => s.slack_channel_id === 'GCUSTOMER').owner_user_id, 'member-2');
});

test('a group DM source is read with its owner\'s token and says it is a group, so a blank task owner is never guessed', async () => {
  const source = { workspace_id: 'ws', slack_team_id: 'T1', slack_channel_id: 'GCUSTOMER', channel_visibility: 'dm', owner_user_id: 'member-1', connection_id: 'conn-1' };
  const group = await slackSourceToken({ db: {}, source, api: async () => ({ channel: { is_mpim: true } }), personal: async () => [groupConnection()] });
  assert.deepEqual(group, { token: 'xoxp-member', group: true });
  const im = await slackSourceToken({ db: {}, source, api: async () => ({ channel: { is_im: true } }), personal: async () => [groupConnection()] });
  assert.deepEqual(im, { token: 'xoxp-member', group: false });
});

test('a group whose members cannot be listed is skipped, and the rest of the connection still reads', async () => {
  const db = database();
  const { api: base } = groupSlack({ DROWAN: [{ ts: ts('2026-10-21T09:00:00Z'), user: 'UROWAN', text: 'still here' }] });
  const api = async (token, method, params) => {
    if (method === 'conversations.members' && params.channel === 'GCUSTOMER') throw new Error('slack_channel_not_found');
    return base(token, method, params);
  };
  await syncPersonalConnection({ db, connection: groupConnection(), api, now: NOW, identity, identityContext: async () => ({}) });
  assert.deepEqual(db.tables.slack_ingestion_sources.map(s => s.slack_channel_id), ['DROWAN']);
  assert.deepEqual(db.rpcs.map(r => r.args.p_body), ['still here']);
});
