// `root runner`'s server half (GET-1289, GET-1293): what a runner says about itself, and when a
// live read starts and what it covers.
//
// Run: node --test apps/api/tests/runner.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runnerOf, waitingOf } from '../src/lib/runner.mjs';
import { isMachinePolling } from '../src/lib/apiRequestLog.mjs';

const NOW = Date.parse('2026-11-13T12:00:00Z');
const ago = (ms) => new Date(NOW - ms).toISOString();

test('a runner names its agent and machine, or it is not one', () => {
  assert.equal(runnerOf({ host: 'mac' }), null);
  assert.equal(runnerOf({ agent: 'gemini', host: 'mac' }), null);
  assert.equal(runnerOf({ agent: 'claude', host: '  ' }), null);
  assert.deepEqual(runnerOf({ agent: 'codex', host: 'box', version: '1.2.0', answered: 4 }),
    { agent: 'codex', host: 'box', version: '1.2.0', limited_until: null, limit_reason: null, auth: 'plan', answered: 4 });
});

test('a plan limit is kept as a time, a bad one dropped', () => {
  assert.equal(runnerOf({ agent: 'claude', host: 'm', limited_until: 'soon' }).limited_until, null);
  assert.equal(runnerOf({ agent: 'claude', host: 'm', limited_until: '2026-11-13T13:00:00Z' }).limited_until, '2026-11-13T13:00:00.000Z');
});

test("a person's waiting count is the newest the worker kept on their runners (GET-1306)", () => {
  const rows = [
    { user_id: 'u', waiting: { email_thread: 9, meeting: 1 }, waiting_at: '2026-11-13T10:00:00Z' },
    { user_id: 'u', waiting: { email_thread: 2, meeting: 0 }, waiting_at: '2026-11-13T11:00:00Z' },
    { user_id: 'v', waiting: { email_thread: 50, meeting: 5 }, waiting_at: '2026-11-13T12:00:00Z' },
  ];
  assert.deepEqual(waitingOf(rows, 'u'), { email_thread: 2, meeting: 0 });
  assert.deepEqual(waitingOf(rows, 'w'), { email_thread: 0, meeting: 0 });
});

test('runner and backfill polling stays out of Agent activity (GET-1306)', () => {
  for (const url of ['/v2/runner/poll', '/v2/runner/calls/abc', '/v2/backfill/own/job-1/calls?limit=3', '/v2/backfill/own/calls/abc']) assert.equal(isMachinePolling({ originalUrl: url }), true, url);
  for (const url of ['/v2/backfill/own', '/v2/backfill/own/estimate', '/v2/backfill/own/job-1/report', '/v2/context']) assert.equal(isMachinePolling({ originalUrl: url }), false, url);
});

// ensureReading against a small fake: one table at a time, answers queued per table.
import { ensureReading } from '../src/lib/runner.mjs';
function fake(tables) {
  const writes = [];
  const from = (name) => {
    const t = tables[name] ?? {};
    const only = [];   // `.in()` filters, applied to `list` (rows without the key pass)
    let cap = Infinity;   // `.limit()`, applied after the filters, as the database does
    const chain = {
      select: () => chain, eq: () => chain, order: () => chain, limit: (n) => { cap = n; return chain; },
      in: (k, vs) => { only.push((r) => !(k in r) || vs.includes(r[k])); return chain; },
      // The only `.or()` here: not a live read (state.live unset or not true).
      or: () => { only.push((r) => r.state?.live !== true); return chain; },
      maybeSingle: async () => ({ data: (t.rows ?? []).shift() ?? null, error: null }),
      then: (r) => r({ data: (t.list ?? []).filter((x) => only.every((f) => f(x))).slice(0, cap), error: null }),
      update: (v) => { writes.push({ name, update: v }); return chain; },
      insert: async (v) => { writes.push({ name, insert: v }); return { error: null }; },
    };
    return chain;
  };
  return { from, writes };
}

test('a runner coming back picks up the backfill it left paused', async () => {
  const db = fake({ contact_enrichment_jobs: { list: [{ job_id: 'j1', status: 'paused_own_model' }] } });
  const r = await ensureReading(db, 'w', 'u', { now: () => NOW });
  assert.deepEqual(r, { job_id: 'j1', resumed: true });
  assert.equal(db.writes[0].update.status, 'own_model_pending');
});

test("a live read of what's new doesn't stand in for the history read (GET-1352)", async () => {
  const live = { job_id: 'live', status: 'own_model_running', state: { live: true } };
  const db = fake({ contact_enrichment_jobs: { list: [live], rows: [live] }, workspaces: { rows: [{ reading: { mode: 'own_plan' } }] } });
  const r = await ensureReading(db, 'w', 'u9', { now: () => NOW, filed: async () => 'filed', synced: async () => ago(60_000), wanted: async () => 90 });
  assert.deepEqual(r, { needs_backfill: true });
});

test('twenty live reads since the history read do not start another history read (2026-11-19)', async () => {
  const lives = Array.from({ length: 25 }, (_, i) => ({ job_id: `l${i}`, status: 'done', created_at: ago(60_000 * (i + 1)), window_days: 1, state: { live: true } }));
  const hist = { job_id: 'h', status: 'done', created_at: ago(3_600_000 * 5), window_days: 90, state: {} };
  const db = fake({ contact_enrichment_jobs: { list: [...lives, hist] }, workspaces: { rows: [{ reading: { mode: 'own_plan' } }] } });
  const r = await ensureReading(db, 'w', 'u7', { now: () => NOW, filed: async () => 'filed', synced: async () => ago(3_600_000 * 24), wanted: async () => 90 });
  assert.equal(r, null);
});

test('a runner coming back also picks up a live read it left paused (2026-11-17)', async () => {
  const paused = { job_id: 'live1', status: 'paused_own_model', state: { live: true } };
  const db = fake({ contact_enrichment_jobs: { list: [paused] } });
  const r = await ensureReading(db, 'w', 'u', { now: () => NOW });
  assert.deepEqual(r, { job_id: 'live1', resumed: true });
  assert.equal(db.writes[0].update.status, 'own_model_pending');
});

test('a paused history read still comes before a paused live read', async () => {
  const live = { job_id: 'live1', status: 'paused_own_model', state: { live: true } };
  const hist = { job_id: 'h1', status: 'paused_own_model', state: {} };
  const db = fake({ contact_enrichment_jobs: { list: [live, hist] } });
  const r = await ensureReading(db, 'w', 'u', { now: () => NOW });
  assert.deepEqual(r, { job_id: 'h1', resumed: true });
});

test('a hosted workspace starts no live read', async () => {
  const db = fake({ contact_enrichment_jobs: { rows: [] }, workspaces: { rows: [{ reading: { mode: 'hosted' } }] } });
  assert.equal(await ensureReading(db, 'w', 'u1', { now: () => NOW }), null);
  assert.equal(db.writes.length, 0);
});

test('the poll starts no live read itself (the worker does); the history read waits for the sync, then starts (GET-1337)', async () => {
  const syncing = fake({ contact_enrichment_jobs: { rows: [] }, workspaces: { rows: [{ reading: { mode: 'own_plan' } }] } });
  assert.deepEqual(await ensureReading(syncing, 'w', 'u2', { now: () => NOW, filed: async () => 'syncing' }), { waiting_for_sync: true });
  const synced = fake({ contact_enrichment_jobs: { rows: [] }, workspaces: { rows: [{ reading: { mode: 'own_plan' } }] } });
  assert.deepEqual(await ensureReading(synced, 'w', 'u3', { now: () => NOW, filed: async () => 'filed', synced: async () => '2026-11-13T10:00:00Z', wanted: async () => 90 }), { needs_backfill: true });
  assert.equal(synced.writes.length, 0);
  const fresh = fake({ contact_enrichment_jobs: { rows: [] }, workspaces: { rows: [{ reading: { mode: 'own_plan' } }] } });
  assert.deepEqual(await ensureReading(fresh, 'w', 'u4', { now: () => NOW, filed: async () => 'none', synced: async () => null, wanted: async () => 90 }), { needs_backfill: true });
});

test('the history read is due when never read, or when a sync finished after the last read began (GET-1337)', async () => {
  const { historyReadDue } = await import('../src/lib/runner.mjs');
  assert.equal(historyReadDue({ readAt: null, syncedAt: null }), true);
  assert.equal(historyReadDue({ readAt: null, syncedAt: '2026-11-13T10:00:00Z' }), true);
  assert.equal(historyReadDue({ readAt: '2026-11-13T11:00:00Z', syncedAt: '2026-11-13T10:00:00Z' }), false);
  assert.equal(historyReadDue({ readAt: '2026-11-13T11:00:00Z', syncedAt: null }), false);
  // A second inbox connected later: its sync finishes after the first read, so it reads again.
  assert.equal(historyReadDue({ readAt: '2026-11-13T11:00:00Z', syncedAt: '2026-11-14T09:00:00Z' }), true);
  // Historical backfill raised past what the last read covered (GET-1339): the extra months are read.
  assert.equal(historyReadDue({ readAt: '2026-11-13T11:00:00Z', syncedAt: null, readDays: 90, wantDays: 180 }), true);
  assert.equal(historyReadDue({ readAt: '2026-11-13T11:00:00Z', syncedAt: null, readDays: 180, wantDays: 90 }), false);
  assert.equal(historyReadDue({ readAt: '2026-11-13T11:00:00Z', syncedAt: null, readDays: 180, wantDays: 180 }), false);
});

// GET-1301: whoever installs a runner wants reading on their own plan.
import { adoptOwnPlan, runnerPoll } from '../src/lib/runner.mjs';
test('a runner checking in switches a hosted workspace to own-plan reading, and only a hosted one', async () => {
  const calls = [];
  const chain = { update: (v) => { calls.push(['update', v]); return chain; }, eq: (c, v) => { calls.push(['eq', c, v]); return chain; }, then: (r) => r({ error: null }) };
  await adoptOwnPlan({ from: () => chain }, 'w');
  assert.deepEqual(calls[0], ['update', { reading: { mode: 'own_plan', fallback_after_hours: null } }]);
  assert.deepEqual(calls.slice(1), [['eq', 'id', 'w'], ['eq', 'reading->>mode', 'hosted']]);
});

test('every poll adopts own-plan reading before it keeps the reading going', async () => {
  const order = [];
  const db = fake({ own_model_runners: {}, contact_enrichment_jobs: { rows: [] } });
  db.from = ((orig) => (n) => { const c = orig(n); if (n === 'own_model_runners') c.upsert = async () => ({ error: null }); return c; })(db.from);
  await runnerPoll(db, 'w', 'u', { agent: 'claude', host: 'mac' }, { limit: 0, now: () => NOW,
    adopt: async () => { order.push('adopt'); }, ensure: async () => { order.push('ensure'); return null; } });
  assert.deepEqual(order, ['adopt', 'ensure']);
});

test('a pause says why; an older runner\'s pause reads as its limit (GET-1303)', () => {
  const at = '2026-11-13T13:00:00Z';
  assert.equal(runnerOf({ agent: 'claude', host: 'm', limited_until: at, limit_reason: 'signed_out' }).limit_reason, 'signed_out');
  assert.equal(runnerOf({ agent: 'claude', host: 'm', limited_until: at }).limit_reason, 'limit');
  assert.equal(runnerOf({ agent: 'claude', host: 'm', limited_until: at, limit_reason: 'nap' }).limit_reason, 'limit');
  assert.equal(runnerOf({ agent: 'claude', host: 'm', limit_reason: 'outage' }).limit_reason, null, 'no pause, no reason');
});

// GET-1307: an idle runner's poll is held open until a call is there, up to 50 seconds.
test('a long poll waits for a call and returns it as soon as it is there', async () => {
  let t = NOW, looks = 0;
  const db = fake({ own_model_runners: {}, contact_enrichment_jobs: { rows: [] } });
  db.from = ((orig) => (n) => { const c = orig(n); if (n === 'own_model_runners') c.upsert = async () => ({ error: null }); return c; })(db.from);
  const { runnerPoll } = await import('../src/lib/runner.mjs');
  // leasePersonCalls reads own_model_calls through the fake: no rows until the third look.
  const orig = db.from;
  db.from = (n) => {
    if (n !== 'own_model_calls') return orig(n);
    // The workflow calls' first pass (GET-1374, .not) finds none; the look that counts is the queue's.
    let workflowsFirst = false;
    const c = { select: () => c, eq: () => c, in: () => c, or: () => c, order: () => c,
      not: () => { workflowsFirst = true; return c; },
      limit: async () => {
        if (workflowsFirst) return { data: [] };
        looks++;
        return { data: looks >= 3 ? [{ id: 'c1', status: 'pending', feature: 'f', request: { messages: [] } }] : [] };
      },
      update: () => c, maybeSingle: async () => ({ data: { id: 'c1' } }) };
    return c;
  };
  const out = await runnerPoll(db, 'w', 'u', { agent: 'claude', host: 'mac' }, { waitMs: 50_000, now: () => t, sleep: async (ms) => { t += ms; },
    adopt: async () => {}, ensure: async () => null });
  assert.equal(out.calls.length, 1);
  assert.equal(t - NOW, 4000, 'two looks of 2 seconds, not the whole 50');
});

test('a poll with nothing to answer comes back at 50 seconds at most, and a check-in never waits', async () => {
  let t = NOW;
  const db = fake({ own_model_runners: {}, contact_enrichment_jobs: { rows: [] } });
  const orig = db.from;
  db.from = (n) => {
    const c = orig(n);
    if (n === 'own_model_runners') c.upsert = async () => ({ error: null });
    if (n === 'own_model_calls') { c.or = () => c; c.limit = async () => ({ data: [] }); }
    return c;
  };
  const { runnerPoll } = await import('../src/lib/runner.mjs');
  await runnerPoll(db, 'w', 'u', { agent: 'claude', host: 'mac' }, { waitMs: 600_000, now: () => t, sleep: async (ms) => { t += ms; }, adopt: async () => {}, ensure: async () => null });
  assert.equal(t - NOW, 50_000);
  t = NOW;
  await runnerPoll(db, 'w', 'u', { agent: 'claude', host: 'mac' }, { limit: 0, waitMs: 50_000, now: () => t, sleep: async (ms) => { t += ms; }, adopt: async () => {}, ensure: async () => null });
  assert.equal(t, NOW);
});

test("a person who has read their history before is not asked to again; a live read is not a history read", async () => {
  const withJobs = (list) => {
    const db = fake({ contact_enrichment_jobs: { rows: [], list }, workspaces: { rows: [{ reading: { mode: 'own_plan' } }] } });
    return db;
  };
  const read = withJobs([{ job_id: 'old', status: 'done', created_at: '2026-11-12T10:00:00Z', window_days: 90, state: {} }]);
  assert.equal(await ensureReading(read, 'w', 'u9', { now: () => NOW, filed: async () => 'filed', synced: async () => '2026-11-11T10:00:00Z', wanted: async () => 90 }), null);
  const raised = withJobs([{ job_id: 'old', status: 'done', created_at: '2026-11-12T10:00:00Z', window_days: 90, state: {} }]);
  assert.deepEqual(await ensureReading(raised, 'w', 'u11', { now: () => NOW, filed: async () => 'filed', synced: async () => '2026-11-11T10:00:00Z', wanted: async () => 180 }), { needs_backfill: true });
  const liveOnly = withJobs([{ job_id: 'live', status: 'done', created_at: '2026-11-12T10:00:00Z', state: { live: true } }]);
  assert.deepEqual(await ensureReading(liveOnly, 'w', 'u10', { now: () => NOW, filed: async () => 'filed', synced: async () => '2026-11-11T10:00:00Z', wanted: async () => 90 }), { needs_backfill: true });
});

test('a runner says whether it reads on a plan or an API key; anything else is a plan (GET-1310)', () => {
  assert.equal(runnerOf({ agent: 'claude', host: 'm', auth: 'api_key' }).auth, 'api_key');
  assert.equal(runnerOf({ agent: 'claude', host: 'm' }).auth, 'plan');
  assert.equal(runnerOf({ agent: 'claude', host: 'm', auth: 'sk-ant-xyz' }).auth, 'plan', 'never a key itself');
});

// GET-1356: reading on your plan, off and on, and removing a runner while it runs.
function pollDb({ removing = false, off = false } = {}) {
  const db = fake({ own_model_runners: { rows: [{ remove_requested_at: removing ? ago(1000) : null }] }, workspace_members: { rows: [{ own_reading_off: off }] }, contact_enrichment_jobs: { rows: [] } });
  const orig = db.from;
  db.from = (n) => {
    const c = orig(n);
    if (n === 'own_model_runners') c.upsert = async () => ({ error: null });
    if (n === 'own_model_calls') throw new Error('no calls are leased');
    return c;
  };
  return db;
}

test('with reading off, a poll leases nothing, starts nothing, and is held like an idle one (GET-1356)', async () => {
  const { runnerPoll } = await import('../src/lib/runner.mjs');
  let t = NOW, ensured = false;
  const out = await runnerPoll(pollDb({ off: true }), 'w', 'u', { agent: 'claude', host: 'mac' }, { waitMs: 45_000, now: () => t, sleep: async (ms) => { t += ms; },
    adopt: async () => {}, ensure: async () => { ensured = true; return { needs_backfill: true }; } });
  assert.deepEqual(out, { calls: [], needs_backfill: false, reading: null, reading_off: true });
  assert.equal(ensured, false);
  assert.equal(t - NOW, 45_000);
});

test('a runner removed in the app is told to uninstall itself, at once (GET-1356)', async () => {
  const { runnerPoll } = await import('../src/lib/runner.mjs');
  let t = NOW;
  const out = await runnerPoll(pollDb({ removing: true, off: true }), 'w', 'u', { agent: 'claude', host: 'mac' }, { waitMs: 45_000, now: () => t, sleep: async (ms) => { t += ms; },
    adopt: async () => {}, ensure: async () => null });
  assert.equal(out.uninstall, true);
  assert.equal(out.calls.length, 0);
  assert.equal(t, NOW);
});

test('removing an offline runner forgets it; an online one is marked for its next poll (GET-1356)', async () => {
  const { removeRunner } = await import('../src/lib/runner.mjs');
  const mk = (seen) => {
    const db = fake({ own_model_runners: { rows: [{ id: 'r1', last_seen_at: seen }] }, workspaces: { rows: [{ ai_runs_on: 'codex' }] } });
    const orig = db.from;
    db.from = (n) => { const c = orig(n); c.delete = () => { db.writes.push({ name: n, delete: true }); return c; }; return c; };
    return db;
  };
  const gone = mk(ago(3 * 3_600_000));
  assert.equal(await removeRunner(gone, 'w', 'u', 'r1', { now: () => NOW }), 'removed');
  // With no Codex runner left, the workspace's AI goes back to ours (GET-1743).
  assert.deepEqual(gone.writes, [{ name: 'own_model_runners', delete: true }, { name: 'workspaces', update: { ai_runs_on: 'ours' } }]);
  const live = mk(ago(30_000));
  assert.equal(await removeRunner(live, 'w', 'u', 'r1', { now: () => NOW }), 'removing');
  assert.equal(live.writes[0].update.remove_requested_at, new Date(NOW).toISOString());
  assert.equal(await removeRunner(fake({ own_model_runners: { rows: [] } }), 'w', 'u', 'r9', { now: () => NOW }), null);
});

test('a Codex runner on a self-host puts all AI on Codex; on Cloud, or for Claude, nothing changes (GET-1743)', async () => {
  const { adoptCodex } = await import('../src/lib/runner.mjs');
  const db = fake({});
  assert.equal(await adoptCodex(db, 'w', { agent: 'codex' }, { selfHosted: true }), true);
  assert.deepEqual(db.writes, [{ name: 'workspaces', update: { ai_runs_on: 'codex' } }]);
  const cloud = fake({});
  assert.equal(await adoptCodex(cloud, 'w', { agent: 'codex' }, { selfHosted: false }), false);
  assert.equal(await adoptCodex(cloud, 'w', { agent: 'claude' }, { selfHosted: true }), false);
  assert.deepEqual(cloud.writes, []);
});

test('the last Claude runner gone puts a workspace on Claude back on ours; a Codex runner left does not keep it (GET-1862)', async () => {
  const { settleAiRunsOn } = await import('../src/lib/runner.mjs');
  const onClaude = (runners) => fake({ workspaces: { rows: [{ ai_runs_on: 'claude' }] }, own_model_runners: { rows: runners } });
  const left = onClaude([]);
  assert.equal(await settleAiRunsOn(left, 'w'), true);
  assert.deepEqual(left.writes, [{ name: 'workspaces', update: { ai_runs_on: 'ours' } }]);
  const ours = fake({ workspaces: { rows: [{ ai_runs_on: 'ours' }] }, own_model_runners: { rows: [] } });
  assert.equal(await settleAiRunsOn(ours, 'w'), false);
  assert.deepEqual(ours.writes, []);
});
