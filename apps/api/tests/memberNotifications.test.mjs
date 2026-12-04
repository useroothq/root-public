// Member notification emails: the daily digest and account signals — who gets what, and once.
//
// Run: node --test apps/api/tests/memberNotifications.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wantsEmail, digestBody, signalsFor, hourBucket, sweepMemberNotifications } from '../src/lib/memberNotifications.mjs';

const NOW = Date.parse('2026-10-28T07:00:30Z');

test('toggle: unset is off; the email channel decides; a stored boolean wins', () => {
  assert.equal(wantsEmail(null, 'daily_digest'), false);
  assert.equal(wantsEmail({ daily_digest: true }, 'daily_digest'), true);
  assert.equal(wantsEmail({ daily_digest: false }, 'daily_digest'), false);
  assert.equal(wantsEmail({ account_signals: { email: false, app: true } }, 'account_signals'), false);
  assert.equal(wantsEmail({ account_signals: { email: true, app: false } }, 'account_signals'), true);
});

test('digest: nothing to say, no email', () => {
  assert.equal(digestBody({ meetings: [], followUps: [], flags: [] }), null);
  const b = digestBody({ meetings: [], followUps: Array.from({ length: 12 }, (_, i) => ({ title: `t${i}` })), flags: [] });
  assert.equal(b.followUps.length, 8);
  assert.equal(b.totals.followUps, 12);
});

test('signals: an admin sees all, a member only what they own', () => {
  const sig = [{ account_id: 'a1' }, { account_id: 'a2' }];
  const owners = new Map([['a1', 'u2']]);
  assert.equal(signalsFor({ role: 'owner', user_id: 'u1' }, sig, owners).length, 2);
  assert.deepEqual(signalsFor({ role: 'member', user_id: 'u2' }, sig, owners), [{ account_id: 'a1' }]);
  assert.deepEqual(signalsFor({ role: 'member', user_id: 'u3' }, sig, owners), []);
});

const ON = { daily_digest: true, account_signals: { email: true, app: true } };

function fakeDb() {
  const log = [];
  const db = {
    log,
    calls: [],
    async workspaces() { return [{ id: 'w1', team_id: 't1', name: 'Acme' }]; },
    async members() {
      return [
        { user_id: 'u1', role: 'owner', email: 'owner@acme.example', notification_prefs: ON },
        { user_id: 'u2', role: 'member', email: 'rep@acme.example', notification_prefs: ON },
        { user_id: 'u3', role: 'member', email: 'off@acme.example', notification_prefs: null }, // never turned them on
      ];
    },
    async worklist() {
      return {
        meetings: [{ entity_id: 'a1', account: 'Globex', when: '2026-10-28T14:00:00Z' }],
        followUps: [{ entity_id: 'a2', title: 'Send the quote', account: 'Initech' }],
        flags: [],
        owners: new Map([['a1', 'u2']]),
      };
    },
    async signals(ws, since, until) {
      db.calls.push([since, until]);
      return [
        { kind: 'buying_signal', account_id: 'a1', title: 'Ready to sign' },
        { kind: 'next_step', account_id: 'a1', title: 'Call Tuesday' }, // a task, not a signal
      ];
    },
    async owners() { return new Map([['a1', 'u2']]); },
    async names() { return new Map([['a1', 'Globex']]); },
    async reserve(teamId, kind, periodStart) {
      if (log.some((r) => r.kind === kind && r.period_start === periodStart)) return false;
      log.push({ team_id: teamId, kind, period_start: periodStart });
      return true;
    },
  };
  return db;
}

test('digest sweep: owner gets the workspace, the member their book, the one who never turned it on nothing; once a day', async () => {
  const db = fakeDb();
  const q = await sweepMemberNotifications(db, { kinds: ['daily_digest'], now: NOW });
  const by = Object.fromEntries(q.map((x) => [x.to[0], x]));
  assert.deepEqual(Object.keys(by).sort(), ['owner@acme.example', 'rep@acme.example']);
  assert.equal(by['owner@acme.example'].totals.followUps, 1);
  assert.equal(by['rep@acme.example'].totals.meetings, 1);
  assert.equal(by['rep@acme.example'].totals.followUps, 0);
  assert.deepEqual(await sweepMemberNotifications(db, { kinds: ['daily_digest'], now: NOW + 3_600_000 }), []);
});

test('signals sweep: the hour before, signals only (no tasks), to whoever owns or administers; once', async () => {
  const db = fakeDb();
  const q = await sweepMemberNotifications(db, { kinds: ['account_signals'], now: NOW });
  assert.deepEqual(db.calls[0], ['2026-10-28T06:00:00.000Z', hourBucket(NOW)]);
  assert.deepEqual(q.map((x) => x.to[0]).sort(), ['owner@acme.example', 'rep@acme.example']);
  for (const x of q) {
    assert.equal(x.signals.length, 1);
    assert.equal(x.signals[0].label, 'Buying signal');
    assert.equal(x.signals[0].account, 'Globex');
  }
  assert.deepEqual(await sweepMemberNotifications(db, { kinds: ['account_signals'], now: NOW + 60_000 }), []);
});
