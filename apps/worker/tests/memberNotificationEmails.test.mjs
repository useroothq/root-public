// Member notification emails: the copy, and that the worker only sends what the api queued.
//
// Run: node --test apps/worker/tests/memberNotificationEmails.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { template, runMemberNotificationEmails } from '../src/workers/memberNotificationEmails.mjs';

test('digest: the counts in the subject, each list under its heading', () => {
  const t = template({
    kind: 'daily_digest', workspaceName: 'Acme',
    meetings: [{ account: 'Globex', when: '2026-10-28T14:00:00Z' }],
    followUps: [{ title: 'Send the quote', account: 'Initech', due: 'Friday' }],
    flags: [],
    totals: { meetings: 1, followUps: 3, flags: 0 },
  });
  assert.equal(t.subject, 'Today: 1 meeting, 3 follow-ups');
  assert.match(t.text, /Meetings today\n- 14:00 UTC · Globex/);
  assert.match(t.text, /Follow-ups you owe\n- Send the quote · Initech · Friday\n- and 2 more/);
  assert.ok(!t.text.includes('Accounts to look at'));
});

test('signals: one signal names it and the account, and links to the account', () => {
  const t = template({ kind: 'account_signals', total: 1, signals: [
    { account_id: 'a1', account: 'Globex', label: 'Buying signal', title: 'Ready to sign', quote: "let's do it", said_by: 'Dana' },
  ] });
  assert.equal(t.subject, 'Buying signal at Globex');
  assert.match(t.text, /Buying signal, Globex: Ready to sign "let's do it" \(Dana\)/);
  assert.match(t.text, /\/companies\/a1/);
});

test('signals: several accounts are counted', () => {
  const t = template({ kind: 'account_signals', total: 3, signals: [
    { account_id: 'a1', account: 'Globex', label: 'Churn risk' },
    { account_id: 'a2', account: 'Initech', label: 'Buying signal' },
    { account_id: 'a2', account: 'Initech', label: 'Budget discussed' },
  ] });
  assert.equal(t.subject, '3 new signals on 2 accounts');
});

test('html escapes what came from a call', () => {
  const t = template({ kind: 'account_signals', total: 1, signals: [{ account: '<b>x</b>', label: 'Churn risk' }] });
  assert.ok(!t.html.includes('<b>x</b>'));
});

test('sends each queued email to its recipient, and nothing without the secret', async () => {
  const sent = [];
  const send = async (m) => { sent.push(m.to); return { sent: true }; };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ queued: [
    { kind: 'account_signals', to: ['a@x.example'], total: 1, signals: [{ label: 'Churn risk' }] },
  ] }) });
  const prev = { s: process.env.WORKER_INTERNAL_SECRET, u: process.env.API_URL };
  try {
    delete process.env.WORKER_INTERNAL_SECRET;
    await runMemberNotificationEmails(['account_signals'], { fetchImpl, send });
    assert.deepEqual(sent, []);
    process.env.WORKER_INTERNAL_SECRET = 's';
    process.env.API_URL = 'http://api.example';
    await runMemberNotificationEmails(['account_signals'], { fetchImpl, send });
    assert.deepEqual(sent, ['a@x.example']);
  } finally {
    if (prev.s === undefined) delete process.env.WORKER_INTERNAL_SECRET; else process.env.WORKER_INTERNAL_SECRET = prev.s;
    if (prev.u === undefined) delete process.env.API_URL; else process.env.API_URL = prev.u;
  }
});
