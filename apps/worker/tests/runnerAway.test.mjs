// A runner away for a day (GET-1303): one email per away stretch, only when reading waits on it.
//
// Run: node --test apps/worker/tests/runnerAway.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { awayToNotify, awayEmail, runRunnerAway } from '../src/workers/runnerAway.mjs';

const NOW = Date.parse('2026-11-14T12:00:00Z');
const h = (n) => new Date(NOW - n * 3_600_000).toISOString();
const R = (o) => ({ id: 'r1', workspace_id: 'w', user_id: 'u', host: 'mac', away_notified_at: null, ...o });

test('away a day: told once; back and away again: told again', () => {
  assert.equal(awayToNotify([R({ last_seen_at: h(5) })], NOW).length, 0, 'five hours is not a day');
  assert.equal(awayToNotify([R({ last_seen_at: h(25) })], NOW).length, 1);
  assert.equal(awayToNotify([R({ last_seen_at: h(25), away_notified_at: h(1) })], NOW).length, 0, 'already told');
  assert.equal(awayToNotify([R({ last_seen_at: h(25), away_notified_at: h(80) })], NOW).length, 1, 'told about an earlier stretch');
});

test('another of the person\'s machines still checking in means no email', () => {
  assert.equal(awayToNotify([R({ last_seen_at: h(30) }), R({ id: 'r2', host: 'box', last_seen_at: h(0.01) })], NOW).length, 0);
});

test('a machine gone a month is not emailed about', () => {
  assert.equal(awayToNotify([R({ last_seen_at: h(24 * 40) })], NOW).length, 0);
});

test('the email says where, since when, and the command', () => {
  const e = awayEmail(R({ last_seen_at: h(25) }), { appUrl: 'https://app.example.com/' });
  assert.equal(e.subject, 'Your reading is waiting');
  assert.match(e.text, /runner on mac hasn't checked in since/);
  assert.match(e.text, /npx @useroothq\/cli@latest runner install/);
  assert.match(e.text, /https:\/\/app\.example\.com\/settings\?section=ai-subscription/);
});

function db({ runners, reading }) {
  const updates = [];
  const from = (t) => {
    const c = {
      select: () => c, eq: () => c, in: () => c,
      limit: async () => ({ data: runners, error: null }),
      maybeSingle: async () => ({ data: { email: 'you@example.com' } }),
      update: (v) => { updates.push(v); return c; },
      then: (r) => r(t === 'workspaces' ? { data: [{ id: 'w', reading }] } : { error: null }),
    };
    return c;
  };
  return { from, updates };
}

test('emails an own-plan workspace\'s person, and marks it told', async () => {
  const d = db({ runners: [R({ last_seen_at: h(25) })], reading: { mode: 'own_plan' } });
  const sent = [];
  const r = await runRunnerAway({ supabase: d, now: () => NOW, send: async (m) => { sent.push(m); return { sent: true }; } });
  assert.equal(r.emailed, 1);
  assert.equal(sent[0].to, 'you@example.com');
  assert.ok(d.updates[0].away_notified_at);
});

test('a hosted workspace reads on its own: no email', async () => {
  const d = db({ runners: [R({ last_seen_at: h(25) })], reading: { mode: 'hosted' } });
  const r = await runRunnerAway({ supabase: d, now: () => NOW, send: async () => { throw new Error('no'); } });
  assert.equal(r.emailed, 0);
});

test('email not configured: not marked told, so it goes out once it is', async () => {
  const d = db({ runners: [R({ last_seen_at: h(25) })], reading: { mode: 'own_plan' } });
  await runRunnerAway({ supabase: d, now: () => NOW, send: async () => ({ sent: false, reason: 'not_configured' }) });
  assert.equal(d.updates.length, 0);
});
