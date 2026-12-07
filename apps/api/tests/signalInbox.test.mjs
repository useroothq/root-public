// The Inbox's rows (GET-1399, GET-1440): who to write to now, and the reason, one row per account.
//
// Run: cd apps/api && node --test tests/signalInbox.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { inboxRows, shapeItem, KINDS } from '../src/lib/signalInbox.mjs';

const NOW = Date.parse('2026-11-17T12:00:00Z');
const daysAgo = (d) => new Date(NOW - d * 86_400_000).toISOString();
const deal = (id, company, quiet, value = 10_000, stage = 'Proposal') => ({
  id, name: `Deal ${id}`, company_id: company, company_name: `Co ${company}`, company_domain: `${company}.example`,
  value, stage, last_activity_at: quiet == null ? null : daysAgo(quiet),
});
const person = (id, company, kind, touches, days, extra = {}) => ({
  contact_id: id, name: `Name ${id}`, email: `${id}@${company ?? 'solo'}.example`, company_id: company, company_name: extra.company_name ?? null,
  domain: extra.domain ?? `${company ?? id}.example`, talks: touches, touches, quiet_days: days, last_at: daysAgo(days), last_title: null,
  group: 'group' in extra ? extra.group : 'prospect', kind, key: extra.key, signal: extra.signal ?? `${kind} line`,
});

test('the kinds are the tabs: Owes reply, Follow-up due, Signal, Stalled; no Re-engage', () => {
  assert.deepEqual(KINDS, ['reply', 'followup', 'signal', 'stalled']);
  assert.equal(shapeItem({ id: 'x', text: 's', status: 'open', evidence: { kind: 'followup' } }).label, 'Follow-up due');
  assert.equal(shapeItem({ id: 'x', text: 's', status: 'open', evidence: { kind: 'signal' } }).label, 'Signal');
});

test('a quiet person with no reason is no row: only reply, follow-up and signal people count', () => {
  const rows = inboxRows({ people: [person('quiet', 'fern', 'reengage', 30, 41), { ...person('none', 'harb', undefined, 5, 20) }], now: NOW });
  assert.deepEqual(rows, []);
});

test('an open deal untouched for 9+ days is Stalled, written to the person last talked to there; a closed one never', () => {
  const lastAt = new Map([['harb', { contact_id: 'dana', name: 'Dana', email: 'dana@harb.example', last_at: daysAgo(12), last_title: 'Demo' }]]);
  const rows = inboxRows({ deals: [deal('d1', 'harb', 12), deal('d2', 'quick', 3), deal('d3', 'never', null), deal('d4', 'gone', 30, 9_000, 'Closed lost')], lastAt, now: NOW });
  assert.deepEqual(rows.map((r) => r.target_id), ['d1']);
  assert.equal(rows[0].signal, 'No activity in 12 days · Proposal');
  assert.equal(rows[0].person.id, 'dana');
});

test('one row per account, the strongest reason in tab order: reply, follow-up, signal, then a stalled deal', () => {
  const rows = inboxRows({
    people: [
      person('sig', 'one', 'signal', 9, 3), person('due', 'one', 'followup', 4, 5), person('wrote', 'one', 'reply', 2, 6),
      person('due2', 'two', 'followup', 3, 2, { key: 'followup:claim-7', signal: 'Said: send the proposal next week, 3 Nov call' }),
      person('sig3', 'three', 'signal', 1, 1),
    ],
    deals: [deal('d1', 'one', 20), deal('d2', 'two', 20), deal('d4', 'four', 20)],
    now: NOW,
  });
  assert.deepEqual(rows.map((r) => [r.kind, r.target_id]), [['reply', 'wrote'], ['followup', 'due2'], ['signal', 'sig3'], ['stalled', 'd4']]);
  assert.equal(rows[1].key, 'followup:claim-7');
  assert.equal(rows[1].signal, 'Said: send the proposal next week, 3 Nov call');
  assert.equal(rows[0].key, `reply:${daysAgo(6).slice(0, 10)}`);
});

test('fit orders rows within a kind; a signal on an account that is not a fit is left out, a reply owed is not', () => {
  const icp = new Map([['great', { score: 95, fit: true }], ['nofit', { score: 80, fit: false }], ['meh', { score: 40, fit: true }], ['nofit2', { score: 10, fit: false }]]);
  const rows = inboxRows({
    people: [person('a', 'meh', 'reply', 2, 5), person('b', 'great', 'reply', 2, 9), person('c', 'nofit', 'signal', 2, 2), person('d', 'nofit2', 'reply', 1, 3)],
    icp, now: NOW,
  });
  assert.deepEqual(rows.map((r) => r.target_id), ['b', 'a', 'd']);
  assert.deepEqual(rows[0].icp, { score: 95, fit: true, reason: null });
});

test('the company reads as its domain when it has no name; people with no company group by domain', () => {
  const rows = inboxRows({
    people: [
      person('many', 'car', 'reply', 34, 14, { domain: 'carlot.ai' }), person('few', 'car', 'reply', 10, 20, { domain: 'carlot.ai' }),
      person('x', null, 'followup', 2, 3, { domain: 'dsec.io', group: null }), person('y', null, 'followup', 1, 3, { domain: 'dsec.io', group: null }),
    ],
    now: NOW,
  });
  assert.deepEqual(rows.map((r) => [r.target_id, r.account.name]), [['many', 'carlot.ai'], ['x', 'dsec.io']]);
  assert.deepEqual(rows[0].account, { id: 'car', name: 'carlot.ai', domain: 'carlot.ai' });
});

test('a vendor or friend never shows, whatever the reason', () => {
  const rows = inboxRows({ people: [person('v', 'vend', 'reply', 3, 5, { group: 'vendor' }), person('f', 'fr', 'followup', 3, 5, { group: 'friend' })], now: NOW });
  assert.deepEqual(rows, []);
});

test('a stored row reads back with its label, and acted reads as done; an old Re-engage row still reads', () => {
  const item = shapeItem({ id: 'r1', text: 'Quiet 41 days', status: 'acted', created_at: daysAgo(1), evidence: { kind: 'reengage', days: 41, person: { id: 'mira' } } });
  assert.equal(item.label, 'Re-engage');
  assert.equal(item.status, 'done');
  assert.equal(item.person.id, 'mira');
});

test('each row carries its person\'s photo, or null without one; a row with no person is left alone (GET-1817)', async () => {
  const { withPhotos } = await import('../src/lib/signalInbox.mjs');
  const rows = withPhotos([
    { id: 'r1', person: { id: 'p1', name: 'Dana Example', email: 'dana@harborline.example' } },
    { id: 'r2', person: { id: 'p2', name: 'Lee Example', email: null } },
    { id: 'r3', person: null },
  ], new Map([['p1', 'https://img.example/p1.jpg']]));
  assert.equal(rows[0].person.photo_url, 'https://img.example/p1.jpg');
  assert.equal(rows[1].person.photo_url, null);
  assert.equal(rows[2].person, null);
});
