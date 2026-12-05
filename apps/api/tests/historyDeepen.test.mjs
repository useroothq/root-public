// The deeper pass on upgrade (GET-1796): a bigger plan reads further back, once, on its own.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deepenHistoryOnUpgrade } from '../src/lib/historyDeepen.mjs';
import { historyDaysOf } from '../src/lib/runner.mjs';

const get = (row, col) => {
  if (!col.includes('->>')) return row[col];
  const [a, b] = col.split('->>');
  const v = row[a]?.[b];
  return v === undefined || v === null ? null : v;
};
function fakeSupabase(tables) {
  return {
    from(name) {
      const rows = tables[name] ?? (tables[name] = []);
      const filters = [];
      const match = () => rows.filter((r) => filters.every((f) => f(r)));
      const q = {
        select() { return q; },
        eq(c, v) { filters.push((r) => get(r, c) === v); return q; },
        is(c, v) { filters.push((r) => (get(r, c) ?? null) === v); return q; },
        not(c, _op, v) { filters.push((r) => (get(r, c) ?? null) !== v); return q; },
        order() { return q; }, limit() { return q; },
        async maybeSingle() { return { data: match()[0] ?? null, error: null }; },
        then(res) { return Promise.resolve({ data: match(), error: null }).then(res); },
      };
      return q;
    },
  };
}

const live = (plan_id) => ({ team_id: 't1', plan_id, status: 'active', stripe_subscription_id: 'sub_1' });
const readJob = { job_id: 'first', workspace_id: 'w1', status: 'done', window_days: 90, state: { started_at: '2026-11-01T00:00:00Z' } };

// Writes the job the way enqueueWorkspaceHistoryBackfill does with `deepen`, minus the contact list.
function enqueueInto(db) {
  const calls = [];
  const enqueue = async (_sb, workspaceId, opts) => {
    calls.push({ workspaceId, ...opts });
    const job_id = `deep-${calls.length}`;
    db.contact_enrichment_jobs.push({ job_id, workspace_id: workspaceId, status: 'pending', window_days: opts.windowDays, state: { deepen: opts.deepen, started_at: 'now' } });
    return job_id;
  };
  return { calls, enqueue };
}

test('Starter to Team queues the extra window, exactly once across replays', async () => {
  const db = { workspaces: [{ id: 'w1', team_id: 't1' }], contact_enrichment_jobs: [{ ...readJob }] };
  const { calls, enqueue } = enqueueInto(db);
  const sb = fakeSupabase(db);
  const first = await deepenHistoryOnUpgrade(sb, 't1', { prevSub: live('level_1'), newPlanId: 'level_2', enqueue });
  assert.deepEqual(first, ['deep-1']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].windowDays, 180);
  assert.deepEqual(calls[0].deepen, { from_days: 90, to_days: 180, plan_id: 'level_2' });
  assert.equal(calls[0].reason, 'plan_upgrade');
  // Stripe sends it again, and updated follows created: nothing more is written.
  assert.deepEqual(await deepenHistoryOnUpgrade(sb, 't1', { prevSub: live('level_1'), newPlanId: 'level_2', enqueue }), []);
  assert.deepEqual(await deepenHistoryOnUpgrade(sb, 't1', { prevSub: live('level_2'), newPlanId: 'level_2', enqueue }), []);
  assert.equal(calls.length, 1);
});

test('a further upgrade past the window already deepened queues again', async () => {
  const db = { workspaces: [{ id: 'w1', team_id: 't1' }], contact_enrichment_jobs: [{ ...readJob }] };
  const { calls, enqueue } = enqueueInto(db);
  const sb = fakeSupabase(db);
  await deepenHistoryOnUpgrade(sb, 't1', { prevSub: live('level_1'), newPlanId: 'level_2', enqueue });
  await deepenHistoryOnUpgrade(sb, 't1', { prevSub: live('level_2'), newPlanId: 'white_glove', enqueue });
  assert.deepEqual(calls.map((c) => c.windowDays), [180, 730]);
});

test('nothing is queued for a same-size or smaller plan, an unread history, a member read or a runner', async () => {
  const cases = [
    { name: 'same window', prev: live('level_2'), next: 'level_3', jobs: [{ ...readJob }] },
    { name: 'a downgrade', prev: live('level_2'), next: 'level_1', jobs: [{ ...readJob }] },
    { name: 'trial to Starter', prev: { team_id: 't1', plan_id: 'trial', status: 'trialing', trial_ends_at: '2099-01-01' }, next: 'level_1', jobs: [{ ...readJob }] },
    { name: 'never read', prev: live('level_1'), next: 'level_2', jobs: [] },
    { name: 'a read never started', prev: live('level_1'), next: 'level_2', jobs: [{ ...readJob, status: 'paused_awaiting_confirmation', state: {} }] },
    { name: 'only a member read', prev: live('level_1'), next: 'level_2', jobs: [{ ...readJob, state: { started_at: 'x', owner_user_id: 'm1' } }] },
    { name: 'reads on its own plan', prev: live('level_1'), next: 'level_2', jobs: [{ ...readJob }], reading: { mode: 'own_plan' } },
  ];
  for (const c of cases) {
    const db = { workspaces: [{ id: 'w1', team_id: 't1', ...(c.reading ? { reading: c.reading } : {}) }], contact_enrichment_jobs: c.jobs };
    const { calls, enqueue } = enqueueInto(db);
    await deepenHistoryOnUpgrade(fakeSupabase(db), 't1', { prevSub: c.prev, newPlanId: c.next, enqueue });
    assert.equal(calls.length, 0, c.name);
  }
});

test('never throws: a failing enqueue leaves the webhook alone', async () => {
  const db = { workspaces: [{ id: 'w1', team_id: 't1' }], contact_enrichment_jobs: [{ ...readJob }] };
  const out = await deepenHistoryOnUpgrade(fakeSupabase(db), 't1', { prevSub: live('level_1'), newPlanId: 'level_2', enqueue: async () => { throw new Error('boom'); } });
  assert.deepEqual(out, []);
});

test('historyDaysOf reads the plan, not a setting', async () => {
  const of = async (sub, ws = { id: 'w1', team_id: 't1', history_days: 365 }) =>
    historyDaysOf(fakeSupabase({ workspaces: [ws], subscriptions: sub ? [sub] : [] }), 'w1', { unlimited: false });
  assert.equal(await of(live('level_1')), 90, 'Starter, whatever history_days says');
  assert.equal(await of(live('level_2')), 180, 'Team');
  assert.equal(await of(live('white_glove')), 730);
  assert.equal(await of(null), 90, 'no plan');
  assert.equal(await of(live('level_2'), { id: 'w1', team_id: null }), 90, 'no team');
  assert.equal(await historyDaysOf(fakeSupabase({}), 'w1', { unlimited: true }), 365, 'billing off reads the sync window');
});
