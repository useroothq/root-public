// Backfill after a sync (GET-1087): the job only reads, the price is what is unread, and the pop-up
// is once per sync.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filedStateOf } from '../src/lib/historyBackfill.mjs';
import { startOwnBackfill } from '../src/lib/ownBackfill.mjs';
import { syncNews, markSyncSeen, syncStatus } from '../src/lib/syncStatus.mjs';
import { PLANS, GATED_INTEGRATIONS, getPlan } from '../src/lib/plans.mjs';
import { readFileSync, existsSync } from 'node:fs';

function fake(tables) {
  return { from(name) {
    const rows = tables[name] ?? (tables[name] = []);
    const fs = []; let patch = null;
    const m = () => rows.filter(r => fs.every(f => f(r)));
    const q = {
      select: () => q, not: () => q, limit: () => q, order: () => q, or: () => q, gte: () => q, lte: () => q, range: () => q,
      eq(k, v) { fs.push(k.includes('->') ? r => (k === 'state->>sync_only' ? String(r.state?.sync_only) : r.state?.own_model?.owner_user_id) === v : r => r[k] === v); return q; },
      is(k) { fs.push(r => (r.state?.owner_user_id ?? null) === null); return q; },
      in(k, vs) { fs.push(r => vs.includes(r[k])); return q; },
      update(p) { patch = p; return q; },
      async insert(row) { rows.push(row); return { error: null }; },
      async maybeSingle() { const r = m(); if (patch) r.forEach(x => Object.assign(x, patch)); return { data: r[0] ?? null }; },
      then(res) { const r = m(); if (patch) r.forEach(x => Object.assign(x, patch)); return res({ data: r.map(x => ({ ...x, owner: x.state?.owner_user_id ?? null })) }); },
    };
    return q;
  } };
}
const sync = (status, state = {}) => ({ job_id: `s${Math.random()}`, workspace_id: 'w', status, state: { sync_only: true, ...state } });

test('filed once a sync that covers this person finished', () => {
  assert.equal(filedStateOf([{ status: 'done', owner: null }], { ownerUserId: 'founder', days: 90 }), 'filed');
  assert.equal(filedStateOf([], { ownerUserId: 'founder', days: 90 }), 'none');
  assert.equal(filedStateOf([{ status: 'failed', owner: null }], { days: 90 }), 'none');
  assert.equal(filedStateOf([{ status: 'running', owner: null }], { ownerUserId: 'founder', days: 90 }), 'syncing');
});

test('a later sync does not hold a read back, but a member waits on their own', () => {
  assert.equal(filedStateOf([{ status: 'running', owner: null }, { status: 'done', owner: null }], { ownerUserId: 'founder', days: 90 }), 'filed');
  assert.equal(filedStateOf([{ status: 'running', owner: 'm' }, { status: 'done', owner: null }], { ownerUserId: 'm', days: 90 }), 'syncing');
  assert.equal(filedStateOf([{ status: 'done', owner: 'other' }], { ownerUserId: 'm', days: 90 }), 'none');
});

test('a window past the sync has to go to the source', () => {
  assert.equal(filedStateOf([{ status: 'done', owner: null }], { days: 730 }), 'none');
});

test('after a sync the own job only reads: no contact list', async () => {
  const t = { contacts: [{ id: 'c', email: 'a@x.example', workspace_id: 'w' }], contact_enrichment_jobs: [sync('done')] };
  await startOwnBackfill(fake(t), 'w', 'u', { days: 90 });
  const job = t.contact_enrichment_jobs.at(-1);
  assert.equal(job.state.filed_only, true);
  assert.deepEqual(job.contacts, []);
  assert.equal(job.status, 'own_model_pending');
});

test('with no sync yet the job files first, as it always did', async () => {
  const t = { contacts: [{ id: 'c', email: 'a@x.example', workspace_id: 'w' }], contact_enrichment_jobs: [] };
  await startOwnBackfill(fake(t), 'w', 'u', { days: 90 });
  const job = t.contact_enrichment_jobs[0];
  assert.equal(job.state.filed_only, undefined);
  assert.equal(job.contacts.length, 1);
});

test('while the sync runs nothing starts, and it says so', async () => {
  const t = { contact_enrichment_jobs: [sync('running')] };
  assert.deepEqual(await startOwnBackfill(fake(t), 'w', 'u', { days: 90 }), { sync_running: true });
  assert.equal(t.contact_enrichment_jobs.length, 1);
});

test('resume still wins over everything: the open job carries on', async () => {
  const t = { contact_enrichment_jobs: [sync('running'), { job_id: 'j', workspace_id: 'w', status: 'paused_own_model', state: { own_model: { owner_user_id: 'u' } } }] };
  assert.deepEqual(await startOwnBackfill(fake(t), 'w', 'u', { days: 90 }), { job_id: 'j', resumed: true });
});

const job = (over) => ({ status: 'done', ...over });

test('the first sync is the whole Sync done, however many finished before anyone looked', () => {
  const n = syncNews([job({ reason: 'connect:fireflies' }), job({ reason: 'connect:gmail_oauth' })]);
  assert.equal(n.first, true);
  assert.equal(n.seen, false);
  assert.equal(n.unseen.length, 2);
});

test('seen is once per sync: a tool connected later speaks again', () => {
  const n = syncNews([job({ reason: 'connect:fireflies' }), job({ reason: 'connect:gmail_oauth', sync_seen_at: 't' })]);
  assert.equal(n.first, false);
  assert.equal(n.seen, false);
  assert.deepEqual(n.tools, ['fireflies']);
  assert.equal(syncNews([job({ sync_seen_at: 't2', reason: 'connect:fireflies' }), job({ sync_seen_at: 't' })]).seen, true);
});

test('a later sync of a tool with no history to read says nothing', () => {
  for (const reason of ['connect:hubspot', 'connect:google_calendar', 'connect:stripe', 'crm_sync', null]) {
    assert.equal(syncNews([job({ reason }), job({ sync_seen_at: 't' })]).seen, true, reason);
  }
});

test('closing the pop-up marks every sync it spoke for', async () => {
  const t = { contact_enrichment_jobs: [
    sync('done', { reason: 'connect:fathom' }), sync('done', { reason: 'connect:granola' }), sync('done', { sync_seen_at: 't' }),
  ] };
  const db = { from: (name) => {
    const q = fake(t).from(name);
    const read = q.select;
    q.select = () => read();
    return q;
  } };
  // The fake hands back rows as they are, so give it the flattened columns the real select aliases.
  for (const j of t.contact_enrichment_jobs) Object.assign(j, { sync_seen_at: j.state.sync_seen_at, reason: j.state.reason });
  assert.equal(await markSyncSeen(db, 'w'), true);
});

test('founder sees running import_history job even when owner_user_id is set', async () => {
  const t = { contact_enrichment_jobs: [
    { job_id: 'ih1', workspace_id: 'w', status: 'running', created_at: '2026-12-14T22:00:00Z',
      owner_user_id: 'founder-1', scope: 'workspace', reason: 'import_history',
      state: { owner_user_id: 'founder-1', reason: 'import_history', approval: { scope: 'workspace' } } },
  ] };
  const st = await syncStatus(fake(t), 'w', null, 'founder-1');
  assert.equal(st.state, 'running');
});

test('every plan has Slack to deliver to and to read (GET-1445: one plan has everything)', () => {
  for (const id of ['level_1', 'team', 'trial', 'free']) {
    assert.equal(PLANS[id].features.slack, true, id);
    assert.equal(PLANS[id].features.slackReading, true, id);
  }
  assert.equal(getPlan('custom').features.slack, true);
  assert.equal(getPlan('custom').features.slackReading, true);
  assert.deepEqual(GATED_INTEGRATIONS, { slack: 'slack', slack_personal: 'slackReading' });
});

test('the app and the server agree on Slack, and reading is gated where it starts', () => {
  const app = readFileSync(new URL('../../frontend/src/config/plans.ts', import.meta.url), 'utf8');
  assert.match(app, /GATED_INTEGRATIONS[^=]*= \{ slack: "slack", slack_personal: "slackReading" \}/);
  // One plan at levels (GET-1445): every plan has both.
  assert.match(app, /slack: true,\s*\n?\s*slackReading: true/);
  const channels = readFileSync(new URL('../src/routes/api/slackChannels.mjs', import.meta.url), 'utf8');
  assert.equal((channels.match(/requireFeature\('slackReading'\)/g) ?? []).length, 3);
  assert.doesNotMatch(channels, /requireFeature\('insights'\)/);
  // The worker's usage gate is Cloud's metering (src/hosted); a self-hosted build has none to check.
  const internalUrl = new URL('../src/hosted/routes/internalCredits.mjs', import.meta.url);
  if (existsSync(internalUrl)) assert.match(readFileSync(internalUrl, 'utf8'), /'slackReading'\)/);
  const events = readFileSync(new URL('../src/routes/slackEvents.mjs', import.meta.url), 'utf8');
  assert.match(events, /part of the Root Custom plan/);
});
