// A backfill on our models is paid from usage (GET-1446): priced before it starts, refused with 402
// when usage is short, never refused where nothing is metered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { backfillUsageUsd, countBackfill, usageCovers, parseBackfillDays } from '../src/lib/backfillUsage.mjs';

const meters = (remaining, { paused = false, unlimited = false } = {}) => ({ unlimited, usage: { remaining, paused, unlimited } });

test('estimate units become usage dollars at list price', () => {
  assert.equal(backfillUsageUsd(0), 0);
  assert.equal(backfillUsageUsd(3000), 4.5);    // 1,500 conversations ≈ $4.50 on gpt-6-luna
  assert.equal(backfillUsageUsd(7), 0.01);
});

test('a backfill is counted at the source and priced, no model call', async () => {
  const db = { from: () => { const q = { select: () => q, eq: () => q, not: () => q, order: () => q, limit: async () => ({ data: [{ email: 'Dana@Harborline.example' }] }) }; return q; } };
  const seen = [];
  const count = async (_sb, ws, addresses, o) => { seen.push([ws, addresses, o]); return { counts: { email_thread: 100, call: 10, meeting: 0 }, meetingCredits: 0, sources: { gmail: 1 } }; };
  const q = await countBackfill(db, 'ws1', 90, { count });
  assert.deepEqual(seen, [['ws1', ['dana@harborline.example'], { days: 90 }]]);
  assert.equal(q.conversations, 110);
  assert.equal(q.credits, 220);
  assert.equal(q.usageUsd, 0.33);
  assert.equal(q.basis, 'counted');
});

test('usage short is a 402 the app can send to Billing; enough or unmetered starts', () => {
  const short = usageCovers(meters(5), 12.5);
  assert.equal(short.ok, false);
  assert.equal(short.status, 402);
  assert.equal(short.body.error, 'usage_short');
  assert.equal(short.body.needUsd, 12.5);
  assert.equal(short.body.remainingUsd, 5);
  assert.equal(usageCovers(meters(20), 12.5).ok, true);
  assert.equal(usageCovers(meters(20, { paused: true }), 0).ok, false);
  assert.equal(usageCovers(meters(null, { unlimited: true }), 999).ok, true);
  assert.equal(usageCovers(null, 999).ok, true, 'a failed meter read fails open');
});

test('days: a whole number up to a year, 90 by default', () => {
  assert.equal(parseBackfillDays(undefined), 90);
  assert.equal(parseBackfillDays('30'), 30);
  assert.equal(parseBackfillDays(400), null);
  assert.equal(parseBackfillDays(1.5), null);
});
