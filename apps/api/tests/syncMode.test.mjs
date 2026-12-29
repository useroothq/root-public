// Which onboarding a workspace gets, and the sync's status (GET-1087).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workspaceSyncMode } from '../src/lib/backfillStart.mjs';
import { countHistoryToRead, distinctMeetingCount, enqueueWorkspaceHistoryBackfill, enqueueWorkspaceSync, SYNC_WINDOW_DAYS } from '../src/lib/historyBackfill.mjs';
import { syncStateOf } from '../src/lib/syncStatus.mjs';

function fake(tables) {
  const inserted = [];
  return {
    inserted,
    from(name) {
      const filters = [];
      const q = {
        select() { return q; }, eq(c, v) { filters.push(r => r[c] === v); return q; },
        in(c, v) { filters.push(r => v.includes(r[c])); return q; }, is() { return q; },
        or() { return q; }, order() { return q; }, limit() { return q; },
        insert(row) { inserted.push(row); return Promise.resolve({ error: null }); },
        async maybeSingle() { return { data: (tables[name] ?? []).find(r => filters.every(f => f(r))) ?? null }; },
        then(res) { return Promise.resolve({ data: (tables[name] ?? []).filter(r => filters.every(f => f(r))) }).then(res); },
      };
      return q;
    },
  };
}
const ws = { workspaces: [{ id: 'w', team_id: 't' }] };
const liveTrial = () => ({ subscriptions: [{ team_id: 't', plan_id: 'trial', status: 'trialing', trial_ends_at: new Date(Date.now() + 86400_000).toISOString() }] });
const sub = (plan_id) => ({ subscriptions: [{ team_id: 't', plan_id, plan_name: plan_id, status: 'active' }] });

test('a new workspace on a level syncs; Enterprise keeps the confirmed backfill (GET-1445)', async () => {
  assert.equal(await workspaceSyncMode(fake({ ...ws, ...sub('level_1') }), 'w', { selfHosted: false }), true);
  assert.equal(await workspaceSyncMode(fake({ ...ws, ...sub('custom') }), 'w', { selfHosted: false }), true, 'custom is level 5');
  assert.equal(await workspaceSyncMode(fake({ ...ws }), 'w', { selfHosted: false }), true, 'no subscription syncs');
  assert.equal(await workspaceSyncMode(fake({ ...ws, ...sub('enterprise') }), 'w', { selfHosted: false }), false);
});

test('a workspace that ran a backfill stays as it is; one on a sync stays on it', async () => {
  const ran = { contact_enrichment_jobs: [{ workspace_id: 'w', started_at: '2026-10-01' }] };
  assert.equal(await workspaceSyncMode(fake({ ...ws, ...sub('api'), ...ran }), 'w', { selfHosted: false }), false);
  const both = { contact_enrichment_jobs: [{ workspace_id: 'w', sync_only: 'true' }, { workspace_id: 'w', started_at: '2026-10-01' }] };
  assert.equal(await workspaceSyncMode(fake({ ...ws, ...sub('api'), ...both }), 'w', { selfHosted: false }), true);
});

test('self-host never syncs', async () => {
  assert.equal(await workspaceSyncMode(fake({ ...ws, ...sub('api') }), 'w', { selfHosted: true }), false);
});

const connected = (name) => ({
  workflow_providers: [{ id: 'p', name }],
  workflow_provider_connections: [{ id: 'c', workspace_id: 'w', provider_id: 'p', owner_user_id: 'u' }],
});

test('connecting email cannot start history without an estimate and approval', async () => {
  const db = fake({ ...ws, ...liveTrial(), ...connected('gmail_oauth'), contacts: [], contact_enrichment_jobs: [] });
  for (const enqueue of [enqueueWorkspaceSync,enqueueWorkspaceHistoryBackfill]) {
    assert.equal(await enqueue(db,'w',{reason:'connect:gmail_oauth'}),null);
    assert.equal(await enqueue(db,'w',{reason:'upgrade',deepen:{days:180}}),null);
  }
  assert.equal(db.inserted.length,0);
});

test('a CRM alone waits, and a payment starts nothing', async () => {
  const none = fake({ workflow_providers: [], workflow_provider_connections: [], contacts: [] });
  assert.equal(await enqueueWorkspaceSync(none, 'w', { reason: 'connect:hubspot' }), null);
  const db = fake({ ...connected('fireflies'), contacts: [] });
  assert.equal(await enqueueWorkspaceSync(db, 'w', { reason: 'payment' }), null);
  assert.equal(db.inserted.length, 0);
});

test('a member connection also requires confirmation', async () => {
  const db = fake({ ...ws, ...liveTrial(), ...connected('granola'), contacts: [], contact_enrichment_jobs: [] });
  assert.equal(await enqueueWorkspaceSync(db, 'w', { ownerUserId: 'other' }), null);
  assert.equal(await enqueueWorkspaceSync(db, 'w', { ownerUserId: 'u' }), null);
  assert.equal(db.inserted.length, 0);
});

test('no plan automatically starts a historical sync', async () => {
  const past = new Date(Date.now() - 86400_000).toISOString();
  const row = (s) => ({ subscriptions: [{ team_id: 't', ...s }] });
  const base = { ...ws, ...connected('gmail_oauth'), contacts: [], contact_enrichment_jobs: [] };
  const lapsed = fake({ ...base, ...row({ plan_id: 'api', status: 'trialing', trial_ends_at: past }) });
  assert.equal(await enqueueWorkspaceSync(lapsed, 'w'), null);
  assert.equal(await enqueueWorkspaceSync(fake({ ...base, ...row({ plan_id: 'free', status: 'active' }) }), 'w'), null);
  assert.equal(await enqueueWorkspaceSync(fake({ ...base }), 'w'), null, 'a team with no row is on Free');
  assert.ok(!await enqueueWorkspaceSync(fake({ ...base, ...row({ plan_id: 'team', status: 'active', stripe_subscription_id: 's' }) }), 'w'));
  const noTeam = fake({ workspaces: [{ id: 'w' }], ...connected('gmail_oauth'), contacts: [], contact_enrichment_jobs: [] });
  assert.ok(!await enqueueWorkspaceSync(noTeam, 'w'), 'a workspace we cannot place stays stopped');
  assert.ok(!await enqueueWorkspaceSync(fake({ ...base, ...row({ plan_id: 'api', status: 'trialing', trial_ends_at: new Date(Date.now() + 86400_000).toISOString() }) }), 'w'));
});

test('the state reads from the jobs', () => {
  assert.equal(syncStateOf([]), 'none');
  assert.equal(syncStateOf([{ status: 'pending' }, { status: 'done' }]), 'running');
  assert.equal(syncStateOf([{ status: 'done' }]), 'done');
  assert.equal(syncStateOf([{ status: 'failed' }]), 'failed');
  assert.equal(syncStateOf([{ status: 'paused_trial_ended' }]), 'stopped');
});

test('a paid read is written as a read in sync mode, not rerouted to a sync', async () => {
  const db = fake({ ...ws, ...sub('api'), ...connected('gmail_oauth'), contacts: [], contact_enrichment_jobs: [{ workspace_id: 'w', sync_only: 'true', status: 'done' }] });
  const paid = { session_id: 'cs_1', credits: 4000, allowance: 4400, days: 365 };
  assert.ok(await enqueueWorkspaceHistoryBackfill(db, 'w', { windowDays: 365, reason: 'paid', paid }));
  const job = db.inserted[0];
  assert.equal(job.status, 'paused_awaiting_confirmation', 'the webhook starts it next');
  assert.equal(job.window_days, 365);
  assert.deepEqual(job.state.paid_backfill, { session_id: 'cs_1', credits: 4000, days: 365 });
  assert.equal(job.state.sync_only, undefined);
});

test('a paid read alone keeps a workspace in sync mode, so subscribing later reads nothing', async () => {
  const paidOnly = { contact_enrichment_jobs: [{ workspace_id: 'w', started_at: '2026-11-01', paid: '{"days":90}' }] };
  assert.equal(await workspaceSyncMode(fake({ ...ws, ...sub('api'), ...paidOnly }), 'w', { selfHosted: false }), true);
});

test('after a sync the estimate is what it filed and nobody read; before one it asks the source', async () => {
  const UUID = '_11111111-2222-3333-4444-555555555555';
  const counted = (n, { readMeeting = null, marked = 0 } = {}) => ({
    from(name) {
      let prop = null;
      const q = {
        select() { return q; }, eq(k, v) { if (k === 'property') prop = v; return q; }, in() { return q; }, gte() { return q; }, lt() { return q; }, like() { return q; },
        limit() { return q; }, order() { return q; }, range() { return q; },
        then(res) {
          if (name === 'contact_enrichment_jobs') return Promise.resolve({ data: n == null ? [] : [{ job_id: 'j' }] }).then(res);
          if (name === 'claims') return Promise.resolve({ data: readMeeting ? [{ id: 'c', ref: readMeeting }] : [] }).then(res);
          if (prop?.startsWith('noema.')) return Promise.resolve({ count: marked, data: [] }).then(res);
          // Each meeting has two attendees, so two rows.
          return Promise.resolve({ count: n ?? 0, data: Array.from({ length: (n ?? 0) * 2 }, (_, i) => ({ id: i, source: 'fireflies', external_id: `ff_m${i >> 1}${UUID}`, source_ref: `source://fireflies/m${i >> 1}` })) }).then(res);
        },
      };
      return q;
    },
  });
  const atSource = async () => ({ counts: { email_thread: 0, meeting: 0, call: 0 }, meetingCredits: 0, sources: {} });
  const filed = await countHistoryToRead(counted(10), 'w', [], { days: 90, atSource });
  assert.ok(filed.counts.email_thread > 0);
  assert.equal(filed.counts.meeting, 10, 'one read per call, not one per attendee');
  assert.equal(filed.counts.call, 0, 'a read cannot take a call in, so it does not price one');
  assert.deepEqual(Object.keys(filed.sources), ['graph']);
  const later = await countHistoryToRead(counted(10, { readMeeting: 'source://fireflies/m3', marked: 2 }), 'w', [], { days: 90, atSource });
  assert.equal(later.counts.meeting, 9, 'a read meeting is off the price');
  assert.equal(later.counts.email_thread, filed.counts.email_thread - 4, 'so are read and skipped threads');
  assert.deepEqual((await countHistoryToRead(counted(null), 'w', [], { days: 90, atSource })).sources, {}, 'no sync yet');
  assert.deepEqual((await countHistoryToRead(counted(10), 'w', [], { days: 730, atSource })).sources, {}, 'past what a sync covers');
  assert.deepEqual((await countHistoryToRead(counted(0), 'w', [], { days: 90, atSource })).sources, {}, 'a sync that filed nothing proves nothing');
});

test('the size plan-fit recommends is a size /subscribe sells', async () => {
  const { recommendedSize, sizeForPurchase } = await import('../src/lib/plans.mjs');
  process.env.STRIPE_PRICE_TEAM = 'price_t'; process.env.STRIPE_PRICE_LEVEL_1 = 'price_a'; process.env.STRIPE_PRICE_LEVEL_2 = 'price_b'; process.env.STRIPE_PRICE_LEVEL_3 = 'price_c';
  try {
    // Conversations a month: Team to 2,000, Managed above (set up with us). Old level prices sell nothing.
    assert.equal(sizeForPurchase(recommendedSize(1500)).priceEnv, 'STRIPE_PRICE_TEAM');
    assert.equal(sizeForPurchase(recommendedSize(100)).priceEnv, 'STRIPE_PRICE_TEAM');
    assert.equal(sizeForPurchase('level_2'), null, 'the old Team is no longer sold');
    assert.equal(recommendedSize(3000), 'white_glove');
    assert.equal(sizeForPurchase(recommendedSize(3000)), null, 'Managed is never a checkout');
    assert.equal(sizeForPurchase(3333), null, 'a size not on sale is refused, never swapped');
  } finally {
    delete process.env.STRIPE_PRICE_TEAM; delete process.env.STRIPE_PRICE_LEVEL_1; delete process.env.STRIPE_PRICE_LEVEL_2; delete process.env.STRIPE_PRICE_LEVEL_3;
  }
});

test('a meeting counts once, by its source or by the id inside external_id', () => {
  const c = '7fb17432-fdb9-4247-92a8-04679494e910', d = 'f086fd64-a425-4768-8721-7ec1d2d8e907';
  assert.equal(distinctMeetingCount([{ id: 1, external_id: `ff_a_${c}` }, { id: 2, external_id: `ff_a_${d}` }, { id: 3, external_id: `ff_b_${c}` }]), 2);
  assert.equal(distinctMeetingCount([{ id: 1, source_ref: 'x' }, { id: 2, source_ref: 'x' }]), 1);
  assert.equal(distinctMeetingCount([{ id: 1, source_ref: `source://fireflies/ff_a_${c}`, external_id: `ff_a_${c}` }, { id: 2, source_ref: `source://fireflies/ff_a_${d}`, external_id: `ff_a_${d}` }]), 1, 'source_ref is per attendee too');
});

test('sync progress: in line, running, or nothing', async () => {
  const { syncProgress } = await import('../src/lib/syncStatus.mjs');
  const extra = { email_threads: 4, meetings: 1, sources: [] };
  assert.equal(syncProgress([{ status: 'done' }], extra), null);
  assert.equal(syncProgress([{ status: 'pending', created_at: 't' }], extra).queued, true);
  const running = syncProgress([{ status: 'pending', created_at: 't2' }, { status: 'running', created_at: 't1' }], extra);
  assert.equal(running.queued, false);
  assert.equal(running.started_at, 't1');
});

test('a member whose mailboxes are all theirs counts what was read, and one sharing a workspace does not', async () => {
  const { onlyTheirMail } = await import('../src/lib/historyBackfill.mjs');
  const db = (owners) => fake({
    workflow_providers: [{ id: 'p1', name: 'gmail_oauth' }, { id: 'p2', name: 'hubspot' }],
    workflow_provider_connections: [...owners.map((o) => ({ workspace_id: 'w', provider_id: 'p1', owner_user_id: o })), { workspace_id: 'w', provider_id: 'p2', owner_user_id: 'other' }],
  });
  assert.equal(await onlyTheirMail(db(['u1', 'u1']), 'w', 'u1'), true);
  assert.equal(await onlyTheirMail(db(['u1', 'u2']), 'w', 'u1'), false);
});

test('the Syncing bar counts the sources a running sync has finished, and is nothing without lanes', async () => {
  const { sourcesFinished } = await import('../src/lib/syncStatus.mjs');
  const lanes = { gmail: { status: 'done' }, google_calendar: { status: 'scanning' }, wispr: { status: 'pending' }, hubspot: { status: 'skipped' } };
  assert.deepEqual(sourcesFinished([{ status: 'running', lanes }]), { done: 1, total: 3 });
  assert.equal(sourcesFinished([{ status: 'running', lanes: null }]), null);
  assert.equal(sourcesFinished([{ status: 'pending', lanes }]), null);
  assert.equal(sourcesFinished([{ status: 'running', lanes: { hubspot: { status: 'skipped' } } }]), null);
});

test('a running sync says how far it is out of 100, from what its sources filed of what they listed (GET-1196)', async () => {
  const { runProgress, syncProgress, sourceShare } = await import('../src/lib/syncStatus.mjs');
  const extra = { email_threads: 0, meetings: 0, sources: [] };
  const job = (sources) => ({ status: 'running', created_at: 't', progress: { sources } });

  // Two sources: calendar done, Gmail a quarter through what it listed. Half plus an eighth.
  const p = runProgress(job({
    google_calendar: { status: 'done', done: 40, total: 40, unit: 'events' },
    gmail: { status: 'running', done: 120, total: 480, unit: 'emails' },
    linkedin: { status: 'skipped' },
  }));
  assert.deepEqual(p, { percent: 62, done: 120, total: 480, unit: 'emails', source: 'gmail' });

  // It grows with every message, not in halves.
  const at = (done) => runProgress(job({ gmail: { status: 'running', done, total: 480, unit: 'emails' } })).percent;
  assert.deepEqual([0, 10, 15, 240, 479].map(at), [0, 2, 3, 50, 99]);

  // Nothing listed yet is nothing done, never a guess; no count to show either.
  assert.deepEqual(runProgress(job({ gmail: { status: 'running' }, wispr: { status: 'pending' } })), { percent: 0 });

  // Every source finished but the job is not done yet: 99, not 100.
  assert.equal(runProgress(job({ gmail: { status: 'done' }, wispr: { status: 'failed' } })).percent, 99);

  // The second of two mailboxes is past the first, whatever its own count.
  assert.equal(sourceShare({ status: 'running', done: 0, total: 900, part: 1, parts: 2 }), 0.5);
  // A count past its total, or a part past its parts, is clamped.
  assert.equal(sourceShare({ status: 'running', done: 600, total: 480 }), 1);
  assert.equal(sourceShare({ status: 'running', done: 1, total: 2, part: 5, parts: 2 }), 0.75);

  // A worker from before the percent: finished lanes of all lanes.
  const lanes = { gmail: { status: 'done' }, google_calendar: { status: 'scanning' }, wispr: { status: 'pending' } };
  assert.deepEqual(runProgress({ status: 'running', lanes }), { percent: 33 });
  assert.equal(runProgress({ status: 'running', lanes: null }), null);
  assert.equal(runProgress({ status: 'pending', progress: { sources: { gmail: { status: 'done' } } } }), null);

  // Through syncProgress: waiting in line has no percent; running has it beside the old `finished`.
  const queued = syncProgress([{ status: 'pending', created_at: 't' }], extra);
  assert.equal(queued.percent, null);
  const running = syncProgress([job({ gmail: { status: 'running', done: 120, total: 480, unit: 'emails' } })], extra);
  assert.equal(running.percent, 25);
  assert.equal(running.done, 120);
  assert.equal(running.total, 480);
  assert.equal(running.unit, 'emails');
  assert.equal(running.finished, null);
});
