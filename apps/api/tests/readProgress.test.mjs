import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readProgressFor, markedThread, readProgressByConnection } from '../src/providers/readProgress.mjs';

const gmail = (id, created_at) => ({ id, created_at, owner_user_id: 'u1', provider: { name: 'gmail_oauth' } });
const wispr = { id: 'w', provider: { name: 'wispr' } };

test('a read marker names its thread, read or skipped', () => {
  assert.equal(markedThread('gmail_abc'), 'abc');
  assert.equal(markedThread('gmail_skip_abc'), 'abc');
});

test('each mailbox has its own percent, and older mail belongs to the first', () => {
  const p = readProgressFor([gmail('new', '2026-11-02'), gmail('old', '2026-11-01')], {
    emails: [
      { thread: 't1', owner_user_id: 'u1' }, { thread: 't1', owner_user_id: 'u1' }, { thread: 't2', owner_user_id: 'u1' },
      { thread: 't3', connection: 'new' }, { thread: 't4', connection: 'new' }, { thread: 't5', connection: 'new' },
    ],
    marked: new Set(['t1', 't2', 't3']),
  });
  assert.deepEqual(p.get('old'), { percent: 100, read: 2, total: 2 });
  assert.deepEqual(p.get('new'), { percent: 33, read: 1, total: 3 });
});

test('a thread in two mailboxes counts once', () => {
  const p = readProgressFor([gmail('a', '1'), gmail('b', '2')], { emails: [{ thread: 't', connection: 'a' }, { thread: 't', connection: 'b' }] });
  assert.equal(p.get('a').total, 1);
  assert.equal(p.get('b').total, 0);
});

test('a meeting is one read however many attendees, and nothing filed is total 0', () => {
  const uuid = (n) => `${n}0000000-0000-4000-8000-000000000000`;
  const meetings = [
    { source: 'wispr', external_id: `wispr_m1_${uuid(1)}` }, { source: 'wispr', external_id: `wispr_m1_${uuid(2)}` },
    { source: 'wispr', external_id: `wispr_m2_${uuid(1)}` },
  ];
  assert.deepEqual(readProgressFor([wispr], { meetings, readRefs: new Set(['source://wispr/m1']) }).get('w'), { percent: 50, read: 1, total: 2 });
  assert.deepEqual(readProgressFor([wispr]).get('w'), { percent: 0, read: 0, total: 0 });
});

test('a source a backfill does not read has no line', () => {
  assert.equal(readProgressFor([{ id: 'h', provider: { name: 'hubspot' } }]).has('h'), false);
});

test('Slack messages show their held history read; a workspace with only Slack still gets its line (GET-1087)', async () => {
  const slackConn = { id: 's', provider: { name: 'slack_personal' } };
  const slack = async () => new Map([['s', { percent: 25, read: 1, total: 4 }]]);
  const p = await readProgressByConnection({}, 'w', [slackConn], { slack });
  assert.deepEqual(p.get('s'), { percent: 25, read: 1, total: 4 });
});
