// A sync files several events and emails at once (GET-1351), never the same person twice.
//
// Run: node --test apps/worker/tests/fasterSync.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withSyncOnly } from '@useroothq/core';
import { fakeDb } from './fakeDb.mjs';
import { keyedLocks, keyedPool, fileConcurrency } from '../src/utils/keyedPool.mjs';
import { fileCalendarEvents, calendarKeys, newestFirst } from '../src/services/calendarSync.mjs';

const tick = () => new Promise((r) => setTimeout(r, 1));

test('items sharing a key run one after another, in order; others run alongside', async () => {
  const run = keyedLocks();
  const log = [];
  const job = (name, ms) => async () => { log.push(`${name}+`); await new Promise((r) => setTimeout(r, ms)); log.push(`${name}-`); };
  await Promise.all([run(['a'], job('1', 15)), run(['a', 'b'], job('2', 1)), run(['c'], job('3', 1))]);
  assert.ok(log.indexOf('1-') < log.indexOf('2+'), 'the second waits for the first on key a');
  assert.ok(log.indexOf('3+') < log.indexOf('1-'), 'an unrelated item does not wait');
});

test('the pool reports every item done, the last call being total of total', async () => {
  const seen = [];
  await keyedPool([1, 2, 3, 4, 5], { limit: 3, keysOf: (n) => [n % 2 ? 'odd' : 'even'], fn: tick, onDone: (d, t) => seen.push([d, t]) });
  assert.deepEqual(seen.at(-1), [5, 5]);
  assert.equal(seen.length, 5);
});

test('one item failing does not stop the others', async () => {
  const filed = [];
  const errors = [];
  await keyedPool(['a', 'boom', 'c'], { limit: 2, fn: async (x) => { if (x === 'boom') throw new Error('x'); filed.push(x); }, onError: (e) => errors.push(e.message) });
  assert.deepEqual(filed.sort(), ['a', 'c']);
  assert.deepEqual(errors, ['x']);
});

test('SYNC_FILE_CONCURRENCY sets how many at once, 8 by default', () => {
  assert.equal(fileConcurrency({}), 8);
  assert.equal(fileConcurrency({ SYNC_FILE_CONCURRENCY: '3' }), 3);
  assert.equal(fileConcurrency({ SYNC_FILE_CONCURRENCY: 'x' }), 8);
});

const ME = 'me@own.example';
const ev = (id, day, guests) => ({
  id, summary: `Call ${id}`,
  start: { dateTime: `2026-10-${String(day).padStart(2, '0')}T15:00:00Z` }, end: { dateTime: `2026-10-${String(day).padStart(2, '0')}T15:30:00Z` },
  attendees: [{ email: ME, self: true, responseStatus: 'accepted' }, ...guests.map((g) => ({ email: g, displayName: g.split('@')[0].replace('.', ' '), responseStatus: 'accepted' }))],
});
const ctx = () => ({ internal: new Set([ME]), ownAddresses: new Set([ME]), ownEmail: ME, internalDomains: new Set(['own.example']), noCrm: true, teammateIds: new Set(), ownEntityIds: new Set(), internalEntityIds: new Set() });

test('newest first: the latest meetings are filed before last year', () => {
  const sorted = newestFirst([ev('old', 1, []), ev('new', 20, []), ev('mid', 10, []), { id: 'gone', status: 'cancelled' }]);
  assert.deepEqual(sorted.map((e) => e.id), ['new', 'mid', 'old', 'gone']);
});

test('an event is keyed by its people and their company, not by our own side or a free mail domain', () => {
  const keys = calendarKeys(ev('a', 1, ['ada.lind@fernpoint.example', 'kim@gmail.com', 'lee@own.example']), ctx());
  assert.ok(keys.includes('ada.lind@fernpoint.example'));
  assert.ok(keys.includes('domain:fernpoint.example'));
  assert.ok(keys.includes('kim@gmail.com'));
  assert.ok(!keys.includes('domain:gmail.com'), 'every gmail guest would wait on every other');
  assert.ok(!keys.includes('domain:own.example'), 'every internal meeting would wait on every other');
  assert.ok(!keys.includes(ME));
});

const fileSix = async (opts) => {
  const db = fakeDb({ entities: [], entity_identifiers: [], workspaces: [{ id: 'ws-1' }], conversations: [], observations: [] });
  const conn = { id: 'c1', workspace_id: 'ws-1', owner_user_id: 'u1', account_email: ME };
  const events = [1, 2, 3, 4, 5, 6].map((d) => ev(`e${d}`, d, ['ada.lind@fernpoint.example', `guest${d}@fernpoint.example`]));
  const progress = [];
  const totals = await withSyncOnly({}, () => fileCalendarEvents(db, conn, events, ctx(), { ...opts, onProgress: (p) => progress.push(p) }));
  const count = (kind, value) => db.tables.entity_identifiers.filter((r) => r.kind === kind && r.value === value).length;
  return { totals, progress, ada: count('email', 'ada.lind@fernpoint.example'), entities: db.tables.entities.length };
};

test('two events filed at once that share a new guest make that guest once', async () => {
  const one = await fileSix({ concurrency: 1 });
  const keyed = await fileSix({ concurrency: 8 });
  assert.equal(keyed.ada, 1, 'one Ada, not one per event');
  assert.equal(keyed.entities, one.entities, 'the same records as filing one at a time');
  assert.equal(keyed.totals.logged, 12);
  assert.deepEqual(keyed.progress.at(-1), { done: 6, total: 6 });
  // The guard is what prevents it: the same run with no keys does make duplicates.
  const loose = await fileSix({ concurrency: 8, keysOf: () => [] });
  assert.ok(loose.ada > 1);
});

import { gmailKeys, searchAll } from '../src/services/gmailSync.mjs';

test('a message is keyed by its thread, its people and a company domain, never our own mailbox', () => {
  const keys = gmailKeys({ thread_id: 't1', from: 'Ada Lind <ada@fernpoint.example>', to: 'me@own.example, kim@gmail.com', cc: null }, 'me@own.example');
  assert.deepEqual(keys.sort(), ['ada@fernpoint.example', 'domain:fernpoint.example', 'kim@gmail.com', 'thread:t1'].sort());
});

test('searches run a few at once, results in query order, and a rate-limited one is tried again', async () => {
  let tries = 0;
  const out = await searchAll(['q1', 'q2', 'q3'], async (q) => {
    if (q === 'q2' && tries++ === 0) throw new Error('429 Too Many Requests');
    await tick();
    return [q];
  }, { concurrency: 3, pauseMs: 1 });
  assert.deepEqual(out, [['q1'], ['q2'], ['q3']]);
  assert.equal(tries, 2);
});

test('any other search failure still fails the read', async () => {
  await assert.rejects(searchAll(['q1'], async () => { throw new Error('token revoked'); }, { pauseMs: 1 }), /token revoked/);
});

import { newestMailFirst } from '../src/services/gmailSync.mjs';

test('mail from several searches is filed newest first', () => {
  const m = (id, at) => ({ messageId: id, messageTimestamp: at });
  const out = newestMailFirst([m('a', '2026-10-01T10:00:00Z'), m('b', String(Date.parse('2026-11-01T10:00:00Z'))), m('c', null), m('d', '2026-10-15T10:00:00Z')]);
  assert.deepEqual(out.map((x) => x.messageId), ['b', 'd', 'a', 'c']);
});

test('a key held by a slow item does not stop the workers taking free items after it (GET-1476)', async () => {
  const started = [];
  let releaseSlow;
  const slow = new Promise((r) => { releaseSlow = r; });
  // Every item shares the teammate key except the ones at the end; the free ones must start while
  // the first "team" item is still running, and team items still run in list order.
  const items = [{ id: 't1', k: ['teammate@us'] }, { id: 't2', k: ['teammate@us'] }, { id: 'f1', k: ['a@x'] }, { id: 'f2', k: ['b@y'] }];
  const run = keyedPool(items, { limit: 3, keysOf: (it) => it.k, fn: async (it) => { started.push(it.id); if (it.id === 't1') await slow; } });
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(started, ['t1', 'f1', 'f2'], 'free items started while t1 runs; t2 waits for t1');
  releaseSlow();
  await run;
  assert.deepEqual(started, ['t1', 'f1', 'f2', 't2']);
});
