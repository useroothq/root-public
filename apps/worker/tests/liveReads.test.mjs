// Live reads (GET-1306): started from the readers' own count of what waits, for people with a runner online.
//
// Run: node --test apps/worker/tests/liveReads.test.mjs
import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { onlinePeople, waitingFor, runLiveReads, _resetLiveReads, LIVE_DAYS } from '../src/workers/liveReads.mjs';

const NOW = Date.parse('2026-11-13T15:00:00Z');
const ago = (s) => new Date(NOW - s * 1000).toISOString();
beforeEach(() => _resetLiveReads());

test('online people: seen in the last two minutes; paused only when every machine is', () => {
  const people = onlinePeople([
    { workspace_id: 'w', user_id: 'a', last_seen_at: ago(10) },
    { workspace_id: 'w', user_id: 'b', last_seen_at: ago(600) },
    { workspace_id: 'w', user_id: 'c', last_seen_at: ago(10), limited_until: ago(-3600) },
    { workspace_id: 'w', user_id: 'd', last_seen_at: ago(10), limited_until: ago(-3600) },
    { workspace_id: 'w', user_id: 'd', last_seen_at: ago(20) },
  ], NOW);
  assert.deepEqual(people.map((p) => [p.user_id, p.paused]), [['a', false], ['c', true], ['d', false]]);
});

test('what waits is what the readers would read, over the live window', async () => {
  let asked;
  const w = await waitingFor({}, 'w', 'u', { deps: { readTheRest: async () => {},
    threadsToRead: async (_s, _w, o) => { asked = o; return { due: [1, 2, 3] }; },
    readFiledMeetings: async (_s, _w, o) => { assert.equal(o.dryRun, true, 'counts, reads nothing'); return { total: 1 }; },
  } });
  assert.deepEqual(w, { email_thread: 3, meeting: 1 });
  assert.equal(asked.days, LIVE_DAYS);
  assert.equal(asked.ownerUserId, 'u');
});

function db({ runners, reading = { mode: 'own_plan' }, open = [] }) {
  const updates = [];
  const from = (t) => {
    const c = {
      select: () => c, eq: () => c, in: () => c,
      limit: async () => (t === 'own_model_runners' ? { data: runners, error: null } : { data: open }),
      update: (v) => { updates.push(v); return c; },
      then: (r) => r(t === 'workspaces' ? { data: [{ id: 'w', reading }] } : { error: null }),
    };
    return c;
  };
  return { from, updates };
}

test('starts a live read when something waits, and keeps the count for the page', async () => {
  const d = db({ runners: [{ workspace_id: 'w', user_id: 'u', last_seen_at: ago(5) }] });
  const started = [];
  const r = await runLiveReads({ supabase: d, now: () => NOW, deps: { readTheRest: async () => {},
    waitingFor: async () => ({ email_thread: 1, meeting: 0 }),
    startLiveRead: async (_s, ws, u, waiting) => { started.push({ ws, u, waiting }); },
  } });
  assert.equal(r.started, 1);
  assert.deepEqual(started[0], { ws: 'w', u: 'u', waiting: { email_thread: 1, meeting: 0 } });
  assert.deepEqual(d.updates[0].waiting, { email_thread: 1, meeting: 0 });
});

test('nothing waiting, a read already open, a hosted workspace, or a paused runner: nothing started', async () => {
  const start = async () => { throw new Error('should not start'); };
  const online = [{ workspace_id: 'w', user_id: 'u', last_seen_at: ago(5) }];
  assert.equal((await runLiveReads({ supabase: db({ runners: online }), now: () => NOW, deps: { readTheRest: async () => {}, waitingFor: async () => ({ email_thread: 0, meeting: 0 }), startLiveRead: start } })).started, 0);
  _resetLiveReads();
  assert.equal((await runLiveReads({ supabase: db({ runners: online, open: [{ job_id: 'j' }] }), now: () => NOW, deps: { readTheRest: async () => {}, waitingFor: async () => ({ email_thread: 4, meeting: 0 }), startLiveRead: start } })).started, 0);
  _resetLiveReads();
  assert.equal((await runLiveReads({ supabase: db({ runners: online, reading: { mode: 'hosted' } }), now: () => NOW, deps: { readTheRest: async () => {}, waitingFor: async () => ({ email_thread: 4, meeting: 0 }), startLiveRead: start } })).started, 0);
  _resetLiveReads();
  const limited = [{ ...online[0], limited_until: ago(-3600) }];
  assert.equal((await runLiveReads({ supabase: db({ runners: limited }), now: () => NOW, deps: { readTheRest: async () => {}, waitingFor: async () => ({ email_thread: 4, meeting: 0 }), startLiveRead: start } })).started, 0);
});

test('a person is looked at once every five minutes', async () => {
  let looks = 0;
  // Checking in all along: seen just now, whenever "now" is.
  const d = db({ runners: [{ workspace_id: 'w', user_id: 'u', last_seen_at: new Date(NOW + 6 * 60_000 - 5000).toISOString() }] });
  const deps = { readTheRest: async () => {}, waitingFor: async () => { looks++; return { email_thread: 0, meeting: 0 }; } };
  await runLiveReads({ supabase: d, now: () => NOW, deps });
  await runLiveReads({ supabase: d, now: () => NOW + 60_000, deps });
  await runLiveReads({ supabase: d, now: () => NOW + 6 * 60_000, deps });
  assert.equal(looks, 2);
});

// GET-1307: reading on your own plan is each person's.
test("everyone without a runner is read on credits, with the runner people's conversations left out", async () => {
  const d = db({ runners: [{ workspace_id: 'w', user_id: 'u', last_seen_at: ago(5) }, { workspace_id: 'w', user_id: 'v', last_seen_at: ago(9000) }] });
  let rest;
  await runLiveReads({ supabase: d, now: () => NOW, deps: { waitForRest: true, waitingFor: async () => ({ email_thread: 0, meeting: 0 }),
    readTheRest: async (_s, ws, people) => { rest = { ws, people }; } } });
  assert.deepEqual(rest, { ws: 'w', people: ['u', 'v'] }, 'an offline runner still keeps its person out: their runner reads when back');
});

test('the rest is read inside the hosted run: the own-plan hold is lifted there, and only there', async () => {
  const { readTheRest } = await import('../src/workers/liveReads.mjs');
  const { ownPlanHolds, _resetOwnPlanCache, mayReadWorkspace } = await import('../src/lib/creditGate.mjs');
  _resetOwnPlanCache();
  let inside, excluded;
  await readTheRest({}, 'w', ['u'], { deps: {
    readFiledMeetings: async (_s, _w, o) => { excluded = o.excludeOwners; inside = await mayReadWorkspace('w'); return {}; },
    readWorkspace: async () => ({}),
  } });
  assert.deepEqual([...excluded], ['u']);
  assert.equal(inside.allowed, true);
  assert.equal(typeof ownPlanHolds, 'function');
});

test('a workspace whose last runner is gone reads on credits again', async () => {
  const updates = [];
  const c = (t) => {
    const ch = { select: () => ch, eq: () => ch, in: () => ch,
      limit: async () => ({ data: [], error: null }),
      update: (v) => { updates.push([t, v]); return ch; },
      then: (r) => r(t === 'workspaces' ? { data: [{ id: 'w', reading: { mode: 'own_plan' } }] } : { error: null }) };
    return ch;
  };
  await runLiveReads({ supabase: { from: c }, now: () => NOW, deps: { readTheRest: async () => {} } });
  assert.deepEqual(updates[0], ['workspaces', { reading: { mode: 'hosted', fallback_after_hours: null } }]);
});
