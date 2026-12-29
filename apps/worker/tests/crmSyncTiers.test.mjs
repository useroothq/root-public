// The CRM auto-sync's two schedules (workers/crmSync.mjs): twice a day the full scope from
// last_synced_at, hourly the HubSpot deals from their own cursor. Both read the same deal scope.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeDb } from './fakeDb.mjs';
import { _syncOneConfig, syncWindow } from '../src/workers/crmSync.mjs';
import { crmPropertySetKey } from '@useroothq/core';

const WS = 'ws-tiers';

function hubspotThatHasNothing() {
  const log = [];
  const fetch = async (url, init = {}) => {
    const u = new URL(url);
    log.push({ path: u.pathname, body: init.body ? JSON.parse(init.body) : null });
    return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ results: [] }), text: async () => '{}' };
  };
  return { fetch, log };
}

function seed(cfg) {
  return fakeDb({
    crm_sync_configs: [cfg],
    workflow_provider_connections: [{ id: 'conn-1', encrypted_credentials: { access_token: 'tok' } }],
  });
}

async function withHubspot(fn) {
  const hs = hubspotThatHasNothing();
  const real = globalThis.fetch;
  const log = console.log;
  globalThis.fetch = hs.fetch;
  console.log = () => {};
  try { await fn(); } finally { globalThis.fetch = real; console.log = log; }
  return hs;
}

const base = { id: 'cfg-1', workspace_id: WS, provider: 'hubspot', connection_id: 'conn-1', auto_sync: true, contacts_synced: 0 };

test('hourly: deals only, from deals_synced_at, and only that cursor moves', async () => {
  const db = seed({ ...base, last_synced_at: '2026-11-17T02:00:00.000Z', deals_synced_at: '2026-11-17T10:30:00.000Z' });
  const hs = await withHubspot(() => _syncOneConfig(db, db.tables.crm_sync_configs[0], { tier: 'deals' }));
  const deals = hs.log.filter(l => l.path === '/crm/v3/objects/deals/search');
  assert.ok(deals.length, 'deals searched');
  assert.ok(deals.every(s => s.body.filterGroups.length === 2), 'with the verdict scope');
  const since = Date.parse('2026-11-17T10:30:00.000Z');
  assert.ok(deals.every(s => s.body.filterGroups.every(g => g.filters.some(f => f.propertyName === 'hs_lastmodifieddate' && f.value === since))));
  assert.equal(hs.log.filter(l => l.path === '/crm/v3/objects/contacts/search').length, 0);
  const update = db.writes.find(w => w.table === 'crm_sync_configs' && w.op === 'update');
  assert.ok(update.set.deals_synced_at, 'hourly cursor advanced');
  assert.equal(update.set.last_synced_at, undefined, 'twice-daily cursor untouched');
});

test('hourly with no cursor of its own starts from the twice-daily one', async () => {
  const db = seed({ ...base, last_synced_at: '2026-11-17T02:00:00.000Z', deals_synced_at: null });
  const hs = await withHubspot(() => _syncOneConfig(db, db.tables.crm_sync_configs[0], { tier: 'deals' }));
  const since = Date.parse('2026-11-17T02:00:00.000Z');
  const s = hs.log.find(l => l.path === '/crm/v3/objects/deals/search');
  assert.ok(s.body.filterGroups[0].filters.some(f => f.value === since));
});

test('twice a day: the full scope, last_synced_at moves (a few minutes back for the index)', async () => {
  const db = seed({ ...base, last_synced_at: '2026-11-17T02:00:00.000Z' });
  const before = Date.now();
  const hs = await withHubspot(() => _syncOneConfig(db, db.tables.crm_sync_configs[0], { tier: 'full' }));
  assert.ok(hs.log.some(l => l.path === '/crm/v3/objects/contacts/search'), 'contact refresh runs');
  for (const o of ['calls', 'emails', 'meetings']) {
    assert.equal(hs.log.filter(l => l.path === `/crm/v3/objects/${o}/search`).length, 0, `${o} not read`);
  }
  assert.equal(hs.log.filter(l => l.path === '/crm/v3/objects/notes/search').length, 1, 'rep notes always sync on full runs');
  const update = db.writes.find(w => w.table === 'crm_sync_configs' && w.op === 'update');
  assert.ok(Date.parse(update.set.last_synced_at) < before, 'starts behind the run, for HubSpot\'s index lag');
  assert.equal(update.set.deals_synced_at, undefined);
});

test('a config already syncing is not run twice at once', async () => {
  const db = seed({ ...base, last_synced_at: '2026-11-17T02:00:00.000Z' });
  const cfg = db.tables.crm_sync_configs[0];
  const hs = await withHubspot(() => Promise.all([
    _syncOneConfig(db, cfg, { tier: 'full' }),
    _syncOneConfig(db, cfg, { tier: 'deals' }),
  ]));
  assert.equal(hs.log.filter(l => l.path === '/crm/v3/pipelines/deals').length, 1, 'one run read HubSpot');
});

// GET-1816: a field the code starts asking for reaches records nobody touched in the CRM.
const KEY = crmPropertySetKey('hubspot');
const usedCursor = (hs, iso) => hs.log.filter(l => l.path === '/crm/v3/objects/deals/search')
  .some(s => s.body.filterGroups.some(g => g.filters.some(f => f.propertyName === 'hs_lastmodifieddate' && f.value === Date.parse(iso))));

test('the synced fields changed: the twice-daily run pulls everything once, then records the fields', async () => {
  const db = seed({ ...base, last_synced_at: '2026-11-17T02:00:00.000Z', synced_properties_key: 'hubspot:old' });
  const hs = await withHubspot(() => _syncOneConfig(db, db.tables.crm_sync_configs[0], { tier: 'full' }));
  assert.ok(hs.log.some(l => l.path === '/crm/v3/objects/deals/search'), 'deals read');
  assert.equal(usedCursor(hs, '2026-11-17T02:00:00.000Z'), false, 'not from the old cursor');
  assert.ok(db.writes.some(w => w.table === 'crm_sync_configs' && w.op === 'update' && w.set.synced_properties_key === KEY), 'the fields recorded');
});

test('the same fields: the twice-daily run stays incremental', async () => {
  const db = seed({ ...base, last_synced_at: '2026-11-17T02:00:00.000Z', synced_properties_key: KEY });
  const hs = await withHubspot(() => _syncOneConfig(db, db.tables.crm_sync_configs[0], { tier: 'full' }));
  assert.equal(usedCursor(hs, '2026-11-17T02:00:00.000Z'), true);
  assert.ok(!db.writes.some(w => w.set?.synced_properties_key), 'nothing to record');
});

test('the sync window: never recorded pulls once, the hourly run and a database without the column never do', () => {
  const at = '2026-11-17T02:00:00.000Z';
  assert.equal(syncWindow({ last_synced_at: at, synced_properties_key: null }, { provider: 'hubspot' }).since, null, 'never recorded');
  assert.equal(syncWindow({ last_synced_at: at, synced_properties_key: KEY }, { provider: 'hubspot' }).since, at);
  assert.equal(syncWindow({ last_synced_at: at }, { provider: 'hubspot' }).since, at, 'no column: not forced');
  assert.equal(syncWindow({ last_synced_at: at, deals_synced_at: '2026-11-17T10:30:00.000Z', synced_properties_key: 'x' }, { provider: 'hubspot', dealsTier: true }).since, '2026-11-17T10:30:00.000Z', 'hourly: its own cursor');
  assert.equal(syncWindow({ last_synced_at: at, synced_properties_key: null }, { provider: 'pipedrive' }).since, at, 'not tracked for other CRMs');
  assert.match(KEY, /^hubspot:[0-9a-f]{8}$/);
});
