import { test } from 'node:test';
import assert from 'node:assert/strict';
import { receiveSlackIngestionEvent, claimSlackIngestionRead } from '../../dist/features/slackIngestion.mjs';

function database(sources = []) {
  const calls = [];
  const db = { calls, from(table) {
    const query = { then: resolve => Promise.resolve({ data: sources, error: null }).then(resolve) };
    for (const op of ['select', 'eq', 'update']) query[op] = (...args) => { calls.push([table, op, ...args]); return query; };
    return query;
  }, async rpc(name, params) { calls.push(['rpc', name, params]); return { error: null }; } };
  return db;
}
const source = { id: 'source', enabled_at: '2026-10-20T00:00:00Z' };
const ts = '1792497600.000001';
const event = (overrides = {}) => ({ type: 'event_callback', team_id: 'T1', event: {
  type: 'message', channel_type: 'channel', channel: 'C1', user: 'U1', text: 'A message', ts, event_ts: ts, ...overrides,
} });

test('opted-in public messages are durably written through the ordered RPC', async () => {
  const db = database([source]);
  assert.equal(await receiveSlackIngestionEvent(db, event()), 1);
  const params = db.calls.find(c => c[0] === 'rpc')[2];
  assert.equal(params.p_body, 'A message');
  assert.equal(params.p_author_id, 'U1');
  assert.equal(params.p_source_id, 'source');
  assert.equal(params.p_version, ts);
  assert.equal(params.p_deleted, false);
});

test('non-opted-in channels, bot messages and DMs are not collected', async () => {
  for (const body of [event({ channel_type: 'im' }), event({ bot_id: 'B1' })]) {
    const db = database([source]);
    assert.equal(await receiveSlackIngestionEvent(db, body), 0);
    assert.equal(db.calls.length, 0);
  }
  const db = database();
  assert.equal(await receiveSlackIngestionEvent(db, event()), 0);
  assert.equal(db.calls.some(c => c[0] === 'rpc'), false);
});

test('an edit replaces the body; a deletion stores an empty tombstone', async () => {
  const editDb = database([source]);
  await receiveSlackIngestionEvent(editDb, event({ subtype: 'message_changed',
    event_ts: '1792497700.000001', message: { user: 'U1', ts, text: 'Edited body', thread_ts: ts } }));
  const edit = editDb.calls.find(c => c[0] === 'rpc')[2];
  assert.equal(edit.p_body, 'Edited body');
  assert.equal(edit.p_conversation_id, ts);
  const deleteDb = database([source]);
  await receiveSlackIngestionEvent(deleteDb, event({ subtype: 'message_deleted', deleted_ts: ts,
    event_ts: '1792497800.000001', previous_message: { user: 'U1', ts, thread_ts: ts, text: 'old' } }));
  const deleted = deleteDb.calls.find(c => c[0] === 'rpc')[2];
  assert.equal(deleted.p_deleted, true);
  assert.equal(deleted.p_body, '');
  assert.equal(deleted.p_conversation_id, ts);
});

test('bot edits and messages before enablement never enter the inbox', async () => {
  const db = database([{ ...source, enabled_at: '2027-01-01T00:00:00Z' }]);
  assert.equal(await receiveSlackIngestionEvent(db, event()), 0);
  assert.equal(await receiveSlackIngestionEvent(database([source]), event({ subtype: 'message_changed',
    message: { bot_id: 'B1', ts, text: 'bot' } })), 0);
});

test('a completed identical fingerprint never reacquires the extraction lease', async () => {
  let updates = 0;
  const db = { from() {
    const query = { then: resolve => Promise.resolve({ data: [], error: null }).then(resolve) };
    for (const op of ['upsert', 'select', 'eq', 'or']) query[op] = () => query;
    query.single = async () => ({ data: { status: 'complete', fingerprint: 'same' } });
    query.update = () => { updates++; return query; };
    return query;
  } };
  assert.equal(await claimSlackIngestionRead(db, 's', 'c', 'same'), false);
  assert.equal(updates, 0);
});


test('private events require explicit private-source consent, including after public conversion', async () => {
  for (const channel_visibility of [undefined, 'public']) {
    const db = database([{ ...source, channel_visibility }]);
    assert.equal(await receiveSlackIngestionEvent(db, event({ channel_type: 'group' })), 0);
    assert.equal(db.calls.some(c => c[0] === 'rpc'), false);
  }
  const privateDb = database([{ ...source, channel_visibility: 'private' }]);
  assert.equal(await receiveSlackIngestionEvent(privateDb, event({ channel_type: 'group' })), 1);
  const changedDb = database([{ ...source, channel_visibility: 'private' }]);
  assert.equal(await receiveSlackIngestionEvent(changedDb, event()), 0);
});
