// A member's Slack history on a self-serve workspace (GET-1087): copied in as a sync, held from the
// live reader, and read in their backfill.
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.ENCRYPTION_KEY ||= 'a'.repeat(64);
const { isHeldSlackConversation } = await import('@useroothq/core/features');
const { readHeldSlack } = await import('../src/workers/slackBackfill.mjs');
const { runSlackIngestion } = await import('../src/workers/slackIngestion.mjs');
const { runSlackPersonalDms, SYNC_DAYS, BACKFILL_DAYS, dmStartsAt } = await import('../src/workers/slackPersonalDms.mjs');

const CREATED = '2026-10-21T10:00:00Z';
const dm = { id: 'src-1', workspace_id: 'ws', slack_team_id: 'T1', slack_channel_id: 'DROWAN', channel_visibility: 'dm',
  owner_user_id: 'member-1', connection_id: 'conn-1', created_at: CREATED, enabled_at: '2025-10-21T10:00:00Z', enabled: true };
const msg = (id, at, conversation = 'hour-1') => ({ id, source_id: 'src-1', conversation_id: conversation, author_id: 'UROWAN',
  body: `message ${id}`, deleted: false, event_version: 1, slack_ts: String(Date.parse(at) / 1000), occurred_at: at, received_at: CREATED });

test('a DM conversation from before its source is history; one with anything newer is live', () => {
  assert.equal(isHeldSlackConversation([msg('1', '2026-05-01T09:00:00Z'), msg('2', '2026-05-01T09:20:00Z')], dm), true);
  assert.equal(isHeldSlackConversation([msg('1', '2026-05-01T09:00:00Z'), msg('3', '2026-10-22T09:00:00Z')], dm), false);
  assert.equal(isHeldSlackConversation([], dm), false, 'an empty reconcile group is not held');
  assert.equal(isHeldSlackConversation([msg('1', '2026-05-01T09:00:00Z')], { ...dm, channel_visibility: 'public' }), false, 'channels are never held');
});

test('a self-serve workspace syncs a year of DMs; Custom keeps thirty days', async () => {
  assert.equal(SYNC_DAYS, 365);
  const seen = {};
  await runSlackPersonalDms({
    db: {}, allowed: async () => true, syncMode: async (_db, ws) => ws === 'self-serve',
    connections: async () => [{ id: 'a', workspace_id: 'self-serve' }, { id: 'b', workspace_id: 'custom' }],
    sync: async ({ connection, historyDays }) => { seen[connection.workspace_id] = historyDays; return { stored: 0 }; },
  });
  assert.deepEqual(seen, { 'self-serve': 365, custom: BACKFILL_DAYS });
  const conn = { encrypted_credentials: { connected_at: CREATED } };
  assert.equal(dmStartsAt(conn, Date.now(), SYNC_DAYS), new Date(Date.parse(CREATED) - 365 * 86_400_000).toISOString());
});

// The live reader's world: one DM source, an old conversation and a new one.
function liveDb(messages) {
  const reads = [];
  return {
    reads,
    from(table) {
      const rows = { slack_ingestion_sources: [dm], slack_ingestion_messages: messages, slack_ingestion_reads: reads }[table] ?? [];
      const f = [];
      const q = {
        select() { return q; }, eq(c, v) { f.push(r => r[c] === v); return q; }, order() { return q; },
        range() { return q; }, upsert() { return q; }, update() { q.updating = true; return q; }, or() { return q; }, neq() { return q; }, like() { return q; }, is() { return q; },
        single: async () => ({ data: { status: 'pending' }, error: null }),
        // The read ledger: nothing read yet, and a claim always takes (one reader in this test).
        then(res, rej) {
          const data = table === 'slack_ingestion_reads' ? (q.updating ? [{ source_id: 'src-1' }] : []) : rows.filter(r => f.every(fn => fn(r)));
          return Promise.resolve({ data, error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
}

test('the live reader leaves held history for the backfill on self-serve, and reads it on Custom', async () => {
  const messages = [msg('1', '2026-05-01T09:00:00Z', 'hour-old'), msg('2', '2026-10-22T09:00:00Z', 'hour-new')];
  const run = async (held) => {
    const read = [];
    const results = await runSlackIngestion({ db: liveDb(messages), now: Date.parse('2026-10-23T00:00:00Z'), allowed: async () => true,
      sourceToken: async () => ({ token: 't', group: false }), held: async () => held, mayRead: async () => ({ allowed: true }),
      authorsOf: async () => new Map([['UROWAN', { side: 'external', name: 'Rowan', contactId: 'person-1', companyId: 'co-1' }]]),
      extract: async ({ conversationId }) => { read.push(conversationId); return { facts: [], insights: 0 }; },
      refreshHealth: async () => {} });
    assert.ok(!results.some(r => r.error), JSON.stringify(results));
    return read.sort();
  };
  assert.deepEqual(await run(true), ['hour-new']);
  assert.deepEqual(await run(false), ['hour-new', 'hour-old']);
});

test('the backfill reads only unread held conversations, with the owner, and reports progress', async () => {
  const held = [
    { source: dm, conversationId: 'hour-a', messages: [msg('1', '2026-05-01T09:00:00Z', 'hour-a')], read: false },
    { source: dm, conversationId: 'hour-b', messages: [msg('2', '2026-06-01T09:00:00Z', 'hour-b')], read: true },
    { source: dm, conversationId: 'hour-c', messages: [msg('3', '2026-07-01T09:00:00Z', 'hour-c')], read: false },
  ];
  const ledger = new Map();
  const db = {
    from() {
      const q = {
        upsert() { return q; }, select() { return q; }, eq(c, v) { q[c] = v; return q; }, update(p) { q.patch = p; return q; },
        or() { return q; }, neq() { return q; }, like() { return q; }, is() { return q; },
        single: async () => ({ data: { status: ledger.get(q.conversation_id) ?? 'pending' }, error: null }),
        then(res, rej) {
          if (q.patch?.status) ledger.set(q.conversation_id, q.patch.status);
          return Promise.resolve({ data: [{ source_id: 'src-1' }], error: null }).then(res, rej);
        },
      };
      return q;
    },
  };
  const extracted = [], progress = [];
  const stats = await readHeldSlack(db, { workspaceId: 'ws', ownerUserId: 'member-1', onProgress: p => progress.push(p) }, {
    held: async () => held, sourceToken: async () => ({ token: 't', group: false }),
    authorsOf: async () => new Map([['UROWAN', { side: 'external', name: 'Rowan', contactId: 'person-1', companyId: 'co-1' }]]),
    extract: async ({ conversationId, owner }) => { extracted.push([conversationId, owner.userId]); return { facts: [] }; },
    refreshHealth: async () => {},
  });
  assert.deepEqual(extracted, [['hour-a', 'member-1'], ['hour-c', 'member-1']]);
  assert.deepEqual(stats, { total: 2, done: 2, read: 2, failed: 0 });
  assert.deepEqual(progress.at(-1), stats);
});

test('a DM that is gone leaves its conversations held and the read carries on', async () => {
  const held = [{ source: dm, conversationId: 'hour-a', messages: [msg('1', '2026-05-01T09:00:00Z', 'hour-a')], read: false }];
  const stats = await readHeldSlack({}, { workspaceId: 'ws', ownerUserId: 'member-1' }, {
    held: async () => held, sourceToken: async () => { throw new Error('slack_dm_unavailable'); },
  });
  assert.deepEqual(stats, { total: 1, done: 1, read: 0, failed: 1 });
});
