// A teammate's own Slack (GET-985): a personal row per member and Slack team, never the
// workspace install, read-only DM scopes, owner-only, and revoked with its own token.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ENCRYPTION_KEY ||= 'b'.repeat(64);
const { savePersonalSlackConnection, PERSONAL_USER_SCOPES } = await import('../src/routes/api/oauthSlack.mjs');
const { sourceScope, canSeeConnection, canManageConnection } = await import('../src/providers/sourceScope.mjs');
const { scopeOf, logoOf } = await import('../src/providers/catalogue.mjs');
const { revokeConnectionTokens } = await import('../src/providers/revoke.mjs');
const { encrypt } = await import('../src/utils/crypto.mjs');

function database(existing = []) {
  const rows = [...existing];
  const writes = [];
  return {
    rows, writes,
    from(table) {
      const f = [];
      let patch = null, inserted = null;
      const q = {
        select() { return q; },
        eq(col, v) { f.push(r => r[col] === v); return q; },
        maybeSingle() { return Promise.resolve({ data: table === 'workflow_providers' ? { id: 'prov-personal' } : null, error: null }); },
        update(p) { patch = p; return q; },
        insert(r) { inserted = { id: `conn-${rows.length + 1}`, ...r }; rows.push(inserted); writes.push(['insert', inserted]); return q; },
        single() { return Promise.resolve({ data: inserted, error: null }); },
        then(res, rej) {
          const hit = rows.filter(r => f.every(fn => fn(r)));
          if (patch) { for (const r of hit) Object.assign(r, patch); writes.push(['update', hit.map(r => r.id), patch]); }
          return Promise.resolve({ data: hit, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

const token = (team = 'T1', user = 'UAVERY') => ({
  ok: true, team: { id: team, name: 'Harborline' }, user_email: 'avery@harborline.example',
  authed_user: { id: user, access_token: 'xoxp-avery', scope: PERSONAL_USER_SCOPES },
});

test('a personal connection is its own owned row under the personal provider, never the workspace install', async () => {
  const db = database();
  const out = await savePersonalSlackConnection(db, { workspaceId: 'ws', userId: 'member-1', token: token(), now: new Date('2026-10-21T10:00:00Z') });
  assert.equal(out.reconnected, false);
  const [, row] = db.writes[0];
  assert.equal(row.provider_id, 'prov-personal');
  assert.equal(row.owner_user_id, 'member-1');
  assert.equal(row.created_by, 'member-1');
  assert.equal(row.account_email, 'avery@harborline.example');
  assert.equal(row.encrypted_credentials.connected_at, '2026-10-21T10:00:00.000Z');
  assert.equal(row.encrypted_credentials.bot_token, undefined, 'no bot token: it cannot act as the workspace bot');
  assert.notEqual(row.encrypted_credentials.user_token, 'xoxp-avery', 'stored encrypted');
});

test('reconnecting updates the same row and keeps when they first connected; another team is another row', async () => {
  const db = database();
  await savePersonalSlackConnection(db, { workspaceId: 'ws', userId: 'member-1', token: token(), now: new Date('2026-10-21T10:00:00Z') });
  const again = await savePersonalSlackConnection(db, { workspaceId: 'ws', userId: 'member-1', token: token(), now: new Date('2026-11-01T10:00:00Z') });
  assert.equal(again.reconnected, true);
  assert.equal(db.rows.length, 1);
  assert.equal(db.rows[0].encrypted_credentials.connected_at, '2026-10-21T10:00:00.000Z');
  await savePersonalSlackConnection(db, { workspaceId: 'ws', userId: 'member-1', token: token('T2'), now: new Date('2026-11-01T10:00:00Z') });
  assert.equal(db.rows.length, 2);
  assert.notEqual(db.rows[0].name, db.rows[1].name, 'names are unique per workspace and provider');
});

test("one member's connect never touches another member's row", async () => {
  const db = database();
  await savePersonalSlackConnection(db, { workspaceId: 'ws', userId: 'member-1', token: token(), now: new Date() });
  await savePersonalSlackConnection(db, { workspaceId: 'ws', userId: 'member-2', token: token('T1', 'UTHEO'), now: new Date() });
  assert.equal(db.rows.length, 2);
  assert.deepEqual(db.rows.map(r => r.owner_user_id), ['member-1', 'member-2']);
});

test('a sign-in without a user token is refused', async () => {
  await assert.rejects(savePersonalSlackConnection(database(), { workspaceId: 'ws', userId: 'm', token: { team: { id: 'T1' }, authed_user: { id: 'U1' } } }), /slack_personal_token_missing/);
});

test('read-only DM and group DM scopes, personal scope, owner-only, the Slack logo', () => {
  assert.deepEqual(PERSONAL_USER_SCOPES.split(','), ['im:history', 'im:read', 'mpim:history', 'mpim:read', 'users:read', 'users:read.email']);
  assert.equal(sourceScope('slack_personal'), 'personal');
  assert.equal(sourceScope('slack'), 'company', 'the workspace install is unchanged');
  assert.equal(scopeOf('slack_personal'), 'personal');
  assert.equal(logoOf('slack_personal'), '/provider-logos/slack.svg');
  const conn = { scope: 'personal', ownerUserId: 'member-1' };
  assert.equal(canSeeConnection({ ...conn, viewerUserId: 'member-2', viewerIsAdmin: true }), false);
  assert.equal(canManageConnection({ ...conn, viewerUserId: 'member-2', viewerIsAdmin: true }), false);
  assert.equal(canManageConnection({ ...conn, viewerUserId: 'member-1', viewerIsAdmin: false }), true);
});

test("disconnecting revokes the member's own token, never the workspace bot", async () => {
  const sent = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => { sent.push([url, opts.headers.Authorization]); return { ok: true }; };
  try {
    await revokeConnectionTokens({ workflow_providers: { name: 'slack_personal' }, encrypted_credentials: { user_token: encrypt('xoxp-avery'), bot_token: encrypt('xoxb-bot') } });
  } finally { globalThis.fetch = realFetch; }
  assert.deepEqual(sent, [['https://slack.com/api/auth.revoke', 'Bearer xoxp-avery']]);
});

test('the Slack messages card gets its description and logo; no other provider loses its own', async () => {
  const { syncCatalogueToDb } = await import('../src/providers/catalogue.mjs');
  const calls = [];
  const db = { from: () => ({
    upsert: (rows) => { calls.push(['upsert', rows]); return Promise.resolve({ error: null }); },
    update: (patch) => ({
      eq: (col, v) => { calls.push(['update', v, patch]); return Promise.resolve({ error: null }); },
      in: (col, vs) => { calls.push(['retire', vs, patch]); return Promise.resolve({ error: null }); },
    }),
  }) };
  await syncCatalogueToDb(db);
  const [, rows] = calls.find(([k]) => k === 'upsert');
  assert.ok(rows.every(r => !('description' in r) && !('logo_url' in r)), 'the bulk upsert never writes those columns');
  const updates = calls.filter(([k]) => k === 'update');
  const personal = updates.find(([, name]) => name === 'slack_personal');
  assert.equal(personal[2].logo_url, '/provider-logos/slack.svg');
  assert.match(personal[2].description, /personal Slack messages/);
  assert.ok(!updates.some(([, name]) => name === 'slack'), 'the workspace Slack card is left as it is');
});

test('the card reads like a mailbox: whose Slack and which one', async () => {
  const db = database();
  await savePersonalSlackConnection(db, { workspaceId: 'ws', userId: 'member-1', token: token(), now: new Date() });
  assert.equal(db.rows[0].name, 'avery@harborline.example · Harborline');
});
