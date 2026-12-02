// The Inbox's Follow-ups (GET-1156): who to get back in touch with, from the conversations' verdicts.
//
// Run: cd apps/api && node --test tests/inboxReconnect.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconnectList } from '../src/routes/api/inbox.mjs';

const NOW = Date.parse('2026-11-04T12:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86_400_000).toISOString();
const v = (ids, groups, d, title = 'Call') => ({ contact_ids: ids, people: groups, group_key: groups[0], occurred_at: daysAgo(d), title, source_ref: `source://wispr/${title}` });

test('someone talked to twice and quiet for a month shows, with the last conversation', () => {
  const rows = reconnectList([v(['mira'], ['partner'], 40, 'Pilot review'), v(['mira'], ['partner'], 90, 'Intro')], { now: NOW });
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].contact_id, rows[0].talks, rows[0].quiet_days, rows[0].last_title, rows[0].group], ['mira', 2, 40, 'Pilot review', 'partner']);
});

test('one conversation, a recent one, a year-old one, a teammate and an invisible record do not', () => {
  const rows = reconnectList([
    v(['once'], ['network'], 40),
    v(['recent'], ['friend'], 5), v(['recent'], ['friend'], 60),
    v(['old'], ['vendor'], 400), v(['old'], ['vendor'], 500),
    v(['mate'], ['teammate'], 40), v(['mate'], ['teammate'], 80),
    v(['marked'], ['prospect'], 40), v(['marked'], ['prospect'], 80),
    v(['private'], ['friend'], 40), v(['private'], ['friend'], 80),
  ], { now: NOW, team: new Set(['marked']), visible: (id) => id !== 'private' });
  assert.deepEqual(rows, []);
});

test('the ones just slipping away come first, and each person is one row across calls', () => {
  const rows = reconnectList([
    v(['a', 'b'], ['customer', 'customer'], 25), v(['a'], ['customer'], 50),
    v(['b'], ['customer'], 70), v(['c'], ['investor'], 100), v(['c'], ['investor'], 200),
  ], { now: NOW });
  assert.deepEqual(rows.map(r => [r.contact_id, r.quiet_days]), [['a', 25], ['b', 25], ['c', 100]]);
});

test('a Gmail ref names its thread; anything else names none', async () => {
  const { gmailThreadOf } = await import('../src/routes/api/inbox.mjs');
  assert.equal(gmailThreadOf('source://gmail/1a15a6b50cc1800d'), '1a15a6b50cc1800d');
  assert.equal(gmailThreadOf('source://gmail/gmail_1a15a6b50cc1800d'), '1a15a6b50cc1800d');
  assert.equal(gmailThreadOf('source://wispr/abc'), null);
  assert.equal(gmailThreadOf(null), null);
});

test("a thread lists each email once, oldest first, a copy in a second mailbox dropped", async () => {
  const { threadMessages } = await import('../src/routes/api/inbox.mjs');
  const rows = [
    { id: 'b', observed_at: '2026-10-22T10:00:00Z', raw: { message_id: 'm2', from: 'mira@example.com', body_text: 'Thanks' } },
    { id: 'a', observed_at: '2026-10-20T10:00:00Z', raw: { message_id: 'm1', from: 'me@example.com', body_text: 'Hi Mira', is_outbound: true } },
    { id: 'c', observed_at: '2026-10-22T10:00:00Z', raw: { message_id: 'm2', from: 'mira@example.com', body_text: 'Thanks' } },
  ];
  assert.deepEqual(threadMessages(rows).map(m => [m.id, m.outbound]), [['a', true], ['b', false]]);
});
