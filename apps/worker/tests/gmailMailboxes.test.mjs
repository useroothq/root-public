import test from 'node:test';
import assert from 'node:assert/strict';
import { scanMailboxes } from '../src/services/contactHistoryEnricher.mjs';

const counted = (pairs, unattributed = 0) => Object.assign(new Map(pairs), { unattributed });

test('every mailbox is read and the counts add up', async () => {
  const seen = [];
  const total = await scanMailboxes([{ id: 'a' }, { id: 'b' }], async (c) => {
    seen.push(c.id);
    return c.id === 'a' ? counted([['p1', 2]], 3) : counted([['p1', 1], ['p2', 4]], 5);
  });
  assert.deepEqual(seen, ['a', 'b']);
  assert.equal(total.get('p1'), 3);
  assert.equal(total.get('p2'), 4);
  assert.equal(total.unattributed, 8);
});

test('a failed mailbox does not stop the next, and still fails the lane', async () => {
  const seen = [];
  await assert.rejects(scanMailboxes([{ id: 'a' }, { id: 'b' }], async (c) => {
    seen.push(c.id);
    if (c.id === 'a') throw new Error('revoked');
    return counted([]);
  }), /revoked/);
  assert.deepEqual(seen, ['a', 'b']);
});

test('connecting one tool syncs that tool, and mail also rereads the notetakers', async () => {
  const { connectionsForSync } = await import('../src/services/contactHistoryEnricher.mjs');
  const all = { gmail_oauth: { id: 'b' }, gmail_mailboxes: [{ id: 'a' }, { id: 'b' }], cal_com: { id: 'c' }, wispr: { id: 'w' }, hubspot: { id: 'h' } };
  assert.deepEqual(Object.keys(connectionsForSync(all, 'cal_com')), ['cal_com']);
  const mail = connectionsForSync(all, 'gmail_oauth');
  assert.deepEqual(Object.keys(mail).sort(), ['gmail_mailboxes', 'gmail_oauth', 'wispr']);
  assert.deepEqual(mail.gmail_mailboxes, [{ id: 'b' }]);
  assert.equal(connectionsForSync(all, null), all);
});

test('why a sync started says what it reads, and a CRM reads everything', async () => {
  const { syncProviderOf } = await import('../src/workers/contactEnrichmentJobs.mjs');
  assert.equal(syncProviderOf('connect:cal_com'), 'cal_com');
  assert.equal(syncProviderOf('connect:hubspot'), null);
  assert.equal(syncProviderOf('several_connected'), null);
  assert.equal(syncProviderOf(undefined), null);
});

test('each mailbox is told which one it is, so two mailboxes are two halves of Gmail (GET-1196)', async () => {
  const seen = [];
  await scanMailboxes([{ id: 'a' }, { id: 'b' }], async (c, i) => { seen.push([c.id, i]); return counted([]); });
  assert.deepEqual(seen, [['a', 0], ['b', 1]]);
});

test('the run says how far each source is, of what it knows it has to file (GET-1196)', async () => {
  const { runProgressTracker } = await import('../src/services/contactHistoryEnricher.mjs');
  const p = runProgressTracker({ gmail: true, google_calendar: true, wispr: true, linkedin: false });
  assert.deepEqual(Object.keys(p.sources), ['gmail', 'google_calendar', 'wispr'], 'a source not connected is not one of them');
  assert.equal(p.sources.gmail.status, 'pending');

  p.start('gmail');
  assert.equal(p.sources.gmail.status, 'running');
  p.step('gmail', { done: 120, total: 480, unit: 'emails' });
  assert.deepEqual(p.sources.gmail, { status: 'running', done: 120, total: 480, unit: 'emails', part: 0, parts: 1 });

  // Never backwards: a lower count, and a second mailbox's first steps are ahead, not behind.
  p.step('gmail', { done: 100, total: 480, unit: 'emails' });
  assert.equal(p.sources.gmail.done, 120);
  p.step('gmail', { done: 10, total: 50, unit: 'emails', part: 1, parts: 2 });
  assert.equal(p.sources.gmail.part, 1);

  // No total, no step: a guess is never written.
  p.start('wispr');
  p.step('wispr', { done: 3, total: 0 });
  assert.deepEqual(p.sources.wispr, { status: 'running' });

  p.finish('gmail');
  assert.equal(p.sources.gmail.status, 'done');
  assert.equal(p.sources.gmail.done, 50, 'done is all of it');
  p.step('gmail', { done: 1, total: 2 });
  assert.equal(p.sources.gmail.status, 'done', 'a finished source stays finished');

  p.start('google_calendar');
  p.finish('google_calendar', true);
  assert.equal(p.sources.google_calendar.status, 'failed');
  p.step('nope', { done: 1, total: 2 });
  assert.equal(p.sources.nope, undefined);
});
