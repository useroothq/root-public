// Who pays for reading (GET-1289): hosted, or each person's own plan, and the fallback a workspace opts into.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readingOf, hostedReadAllowed, runnerOnline } from '../src/llm/readingMode.mjs';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3_600_000).toISOString();

test('anything unknown reads as hosted, as before', () => {
  assert.deepEqual(readingOf(null), { mode: 'hosted', fallback_after_hours: null });
  assert.deepEqual(readingOf({ mode: 'free' }), { mode: 'hosted', fallback_after_hours: null });
  assert.deepEqual(readingOf({ mode: 'own_plan', fallback_after_hours: 0 }), { mode: 'own_plan', fallback_after_hours: null });
  assert.deepEqual(readingOf({ mode: 'own_plan', fallback_after_hours: 6 }), { mode: 'own_plan', fallback_after_hours: 6 });
});

test('hosted reads on our model', () => {
  assert.deepEqual(hostedReadAllowed({ mode: 'hosted' }, null, NOW), { allowed: true, reason: null });
});

test('own plan never reads on our model without a fallback, however long the runner is away', () => {
  assert.deepEqual(hostedReadAllowed({ mode: 'own_plan' }, null, NOW), { allowed: false, reason: 'own_plan' });
  assert.deepEqual(hostedReadAllowed({ mode: 'own_plan' }, hoursAgo(500), NOW), { allowed: false, reason: 'own_plan' });
});

test('the fallback opens hosted reading only once every runner has been away that long', () => {
  const r = { mode: 'own_plan', fallback_after_hours: 6 };
  assert.equal(hostedReadAllowed(r, hoursAgo(1), NOW).allowed, false);
  assert.deepEqual(hostedReadAllowed(r, hoursAgo(7), NOW), { allowed: true, reason: 'fallback' });
  assert.deepEqual(hostedReadAllowed(r, null, NOW), { allowed: true, reason: 'fallback' }, 'never seen is away');
});

test('a runner is online for two minutes after its heartbeat', () => {
  assert.equal(runnerOnline(new Date(NOW - 30_000).toISOString(), NOW), true);
  assert.equal(runnerOnline(new Date(NOW - 5 * 60_000).toISOString(), NOW), false);
  assert.equal(runnerOnline(null, NOW), false);
});
