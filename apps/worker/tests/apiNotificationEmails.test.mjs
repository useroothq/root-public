// API-plan notification emails (GET-635): the copy, and that the worker only sends what the api queued.
//
// Run: node --test apps/worker/tests/apiNotificationEmails.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { template, runApiNotificationEmails } from '../src/workers/apiNotificationEmails.mjs';

test('webhook failures: names the endpoint, the count and the last status', () => {
  const t = template({ kind: 'webhook_failures', subscriptionName: 'CRM sync', url: 'https://a.example/hook', failures: 3, lastStatus: 500 });
  assert.equal(t.subject, 'Your webhook "CRM sync" keeps returning errors');
  assert.match(t.text, /The last 3 deliveries to "CRM sync" \(https:\/\/a\.example\/hook\) failed\. The last attempt got a 500\./);
  assert.match(t.text, /\/webhooks/);
});

test('usage low: the dollars, plainly (GET-1446)', () => {
  const t = template({ kind: 'credits_low', used: 16, included: 20, percentUsed: 80 });
  assert.equal(t.subject, "You've used 80% of this month's usage");
  assert.match(t.text, /\$16 of the \$20 of usage/);
  assert.match(t.text, /\/usage/);
});

test('html escapes what the customer named', () => {
  const t = template({ kind: 'webhook_failures', subscriptionName: '<b>x</b>', url: 'https://a.example/hook', failures: 3 });
  assert.ok(!t.html.includes('<b>x</b>'));
});

test('sends each queued alert to each recipient, and nothing without the secret', async () => {
  const sent = [];
  const send = async (m) => { sent.push(m.to); return { sent: true }; };
  const fetchImpl = async () => ({ ok: true, json: async () => ({ queued: [
    { kind: 'credits_low', to: ['a@x.example', 'b@x.example'], used: 1, included: 2, percentUsed: 80 },
  ] }) });
  const prev = { s: process.env.WORKER_INTERNAL_SECRET, u: process.env.API_URL };
  try {
    delete process.env.WORKER_INTERNAL_SECRET;
    await runApiNotificationEmails(['credits_low'], { fetchImpl, send });
    assert.deepEqual(sent, []);
    process.env.WORKER_INTERNAL_SECRET = 's'; process.env.API_URL = 'http://api';
    await runApiNotificationEmails(['credits_low'], { fetchImpl, send });
    assert.deepEqual(sent, ['a@x.example', 'b@x.example']);
  } finally {
    if (prev.s === undefined) delete process.env.WORKER_INTERNAL_SECRET; else process.env.WORKER_INTERNAL_SECRET = prev.s;
    if (prev.u === undefined) delete process.env.API_URL; else process.env.API_URL = prev.u;
  }
});

test('conversations running low (GET-1799): conversations, the reset date, what keeps working, no dollars', async () => {
  const { template } = await import('../src/workers/apiNotificationEmails.mjs');
  const low = template({ kind: 'conversations_low', threshold: 80, used: 400, included: 500, resetsAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(low.subject, "You've read 400 of your 500 conversations this month");
  assert.match(low.text, /pauses reading new ones until December 1/);
  assert.match(low.text, /The app, MCP and your agents keep working/);
  assert.match(low.text, /See plans: .*section=billing&change=1/);

  const paused = template({ kind: 'conversations_low', threshold: 100, used: 2000, included: 2000, resetsAt: '2026-12-01T00:00:00.000Z' });
  assert.equal(paused.subject, 'Reading is paused until December 1');
  assert.match(paused.text, /all 2,000 conversations/);
  assert.match(paused.html, /See plans/);

  for (const t of [low, paused]) {
    assert.doesNotMatch(t.text + t.subject, /\$|usage|credit|top up/i, 'no dollars, usage or credits');
    assert.doesNotMatch(t.text + t.subject, /—/, 'no em dashes');
  }
  // No reset date known: still reads.
  assert.equal(template({ kind: 'conversations_low', threshold: 100, used: 500, included: 500 }).subject, 'Reading is paused for this month');
});
