// HubSpot sync: the CRM's verdicts, not its log (2026-11-17).
//
// One scope on connect and on every later run: deals open or closed in 24 months (in the pipelines
// that count), the companies they sit on plus customers, the people on those deals as identity links,
// and no HubSpot conversations unless the workspace turns them on. Matched into the records Root
// already holds, never duplicated. A cursor that cannot freeze, and no duplicate observations.
//
// The sync runs end to end against an in-memory HubSpot (filters applied the way the search API
// applies them) and an in-memory database whose `companies` / `contacts` views write identifiers the
// way the INSTEAD OF triggers do.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  syncCrmProvider, hubspotDealScopeGroups, countingPipelineIds, isHubspotCustomerCompany, closedStageIdsOf,
  crmCursorAfterRun, crmFactExternalId, CRM_CURSOR_OVERLAP_MS, buildStageIndex, hubspotPipelineToCrm,
} from '../dist/integrations/crm/index.js';
import { evaluateCreateGate } from '../dist/services/crmPush.js';
import { contentOpenOn, loadMessageViewer, forgetMessageViewers, canReadMessage } from '../dist/privacy/messagePrivacy.mjs';
import { fakeDb } from '../../../apps/worker/tests/fakeDb.mjs';
import { sqlFunction, sqlStatement } from '../../../scripts/lib/schema-sql.mjs';

const WS = 'ws-1';
const NOW = Date.parse('2026-11-17T12:00:00Z');
const ENGAGEMENTS = ['calls', 'emails', 'meetings', 'notes'];

// ── an in-memory HubSpot ────────────────────────────────────────────────────

function portal() {
  const t = (iso) => iso;
  return {
    pipelines: [
      { id: 'default', label: 'Sales', displayOrder: 0, stages: [
        { id: 's_open', label: 'Proposal', displayOrder: 0, metadata: { isClosed: 'false', probability: '0.5' } },
        { id: 's_won', label: 'Won', displayOrder: 1, metadata: { isClosed: 'true', probability: '1.0' } },
        { id: 's_lost', label: 'Lost', displayOrder: 2, metadata: { isClosed: 'true', probability: '0.0' } },
      ] },
    ],
    companies: [
      { id: '101', properties: { name: 'Acme', domain: 'acme.com', lifecyclestage: 'opportunity', num_associated_deals: '2', hs_lastmodifieddate: t('2026-10-01T00:00:00Z') } },
      { id: '102', properties: { name: 'Oldco', domain: 'oldco.com', lifecyclestage: 'lead', num_associated_deals: '1', hs_lastmodifieddate: t('2026-10-01T00:00:00Z') } },
      { id: '103', properties: { name: 'Custco', domain: 'custco.com', lifecyclestage: 'customer', num_associated_deals: '0', hs_lastmodifieddate: t('2026-10-01T00:00:00Z') } },
      { id: '104', properties: { name: 'Prospect', domain: 'prospect.io', lifecyclestage: 'lead', num_associated_deals: '0', hs_lastmodifieddate: t('2026-10-01T00:00:00Z') } },
    ],
    deals: [
      { id: '201', properties: { dealname: 'Acme new', dealstage: 's_open', pipeline: 'default', amount: '1000', closedate: '2026-12-01T00:00:00Z', hs_lastmodifieddate: '2026-10-02T00:00:00Z' } },
      { id: '202', properties: { dealname: 'Oldco 2022', dealstage: 's_lost', pipeline: 'default', amount: '500', closedate: '2022-03-01T00:00:00Z', hs_lastmodifieddate: '2026-10-02T00:00:00Z' } },
      { id: '203', properties: { dealname: 'Acme won', dealstage: 's_won', pipeline: 'default', amount: '2000', closedate: '2025-06-01T00:00:00Z', hs_lastmodifieddate: '2026-10-02T00:00:00Z' } },
    ],
    contacts: [
      { id: '301', properties: { firstname: 'Ana', lastname: 'Ruiz', email: 'ana@acme.com', jobtitle: 'CFO', num_associated_deals: '1', lastmodifieddate: '2026-10-03T00:00:00Z' } },
      { id: '302', properties: { firstname: 'Old', lastname: 'Timer', email: 'old@oldco.com', num_associated_deals: '1', lastmodifieddate: '2026-10-03T00:00:00Z' } },
      { id: '303', properties: { firstname: 'Ran', lastname: 'Dom', email: 'ran@prospect.io', num_associated_deals: '0', lastmodifieddate: '2026-10-03T00:00:00Z' } },
      { id: '304', properties: { firstname: 'Bob', lastname: 'Gee', email: 'bob@gmail.com', jobtitle: 'Owner', num_associated_deals: '1', lastmodifieddate: '2026-10-03T00:00:00Z' } },
    ],
    assoc: {
      'deals/companies': { 201: ['101'], 202: ['102'], 203: ['101'] },
      'deals/contacts': { 201: ['301'], 202: ['302', '304'], 203: [] },
      'contacts/companies': { 301: ['101'], 302: ['102'], 303: ['104'], 304: ['102'] },
    },
    calls: [{ id: '901', properties: { hs_timestamp: '2026-10-05T00:00:00Z', hs_call_body: 'hi', hs_lastmodifieddate: '2026-10-05T00:00:00Z' } }],
  };
}

const num = (v) => {
  if (typeof v === 'number') return v;
  const d = Date.parse(v);
  if (/^\d{4}-\d\d-\d\d/.test(String(v)) && Number.isFinite(d)) return d;
  return Number(v);
};
function matches(rec, f) {
  const raw = f.propertyName === 'hs_object_id' ? rec.id : rec.properties?.[f.propertyName];
  switch (f.operator) {
    case 'EQ': return f.propertyName === 'hs_object_id' ? String(raw) === String(f.value)
      : (typeof f.value === 'number' ? num(raw) === f.value : String(raw) === String(f.value));
    case 'GT': return f.propertyName === 'hs_object_id' ? String(raw) > String(f.value) : num(raw) > Number(f.value);
    case 'GTE': return num(raw) >= Number(f.value);
    case 'IN': return f.values.map(String).includes(String(raw));
    case 'NOT_IN': return !f.values.map(String).includes(String(raw));
    default: throw new Error(`fake HubSpot: operator ${f.operator}`);
  }
}

function fakeHubspot(p) {
  const log = [];
  const json = (body, status = 200) => ({
    ok: status < 400, status, headers: { get: () => null },
    json: async () => body, text: async () => JSON.stringify(body),
  });
  const fetch = async (url, init = {}) => {
    const body = init.body ? JSON.parse(init.body) : null;
    const u = new URL(url);
    log.push({ path: u.pathname, body });
    if (u.pathname === '/crm/v3/pipelines/deals') return json({ results: p.pipelines });
    if (u.pathname === '/crm/v3/owners') return json({ results: [] });
    if (u.pathname.startsWith('/crm/v3/properties/')) return json({ results: [] });
    if (u.pathname === '/crm/v3/objects/products') return json({ results: [] });
    let m = u.pathname.match(/^\/crm\/v3\/objects\/([^/]+)\/search$/);
    if (m) {
      const all = p[m[1]] ?? [];
      const groups = body.filterGroups ?? [];
      let rows = groups.length ? all.filter(r => groups.some(g => g.filters.every(f => matches(r, f)))) : [...all];
      const sortBy = body.sorts?.[0]?.propertyName;
      rows.sort((a, b) => sortBy === 'hs_object_id' ? String(a.id).localeCompare(String(b.id))
        : num(a.properties[sortBy]) - num(b.properties[sortBy]) || String(a.id).localeCompare(String(b.id)));
      const start = Number(body.after ?? 0);
      // The search ceiling: paging past 10,000 results is refused, as HubSpot does.
      if (start >= 10_000) return json({ message: 'paging past 10000' }, 400);
      const page = rows.slice(start, start + body.limit);
      const next = start + body.limit < rows.length ? String(start + body.limit) : null;
      return json({ results: page, ...(next ? { paging: { next: { after: next } } } : {}) });
    }
    m = u.pathname.match(/^\/crm\/v3\/objects\/([^/]+)\/batch\/read$/);
    if (m) {
      const want = new Set(body.inputs.map(i => String(i.id)));
      return json({ results: (p[m[1]] ?? []).filter(r => want.has(String(r.id))) });
    }
    m = u.pathname.match(/^\/crm\/v4\/associations\/([^/]+)\/([^/]+)\/batch\/read$/);
    if (m) {
      const map = p.assoc[`${m[1]}/${m[2]}`] ?? {};
      return json({ results: body.inputs.filter(i => map[i.id]?.length).map(i => ({ from: { id: i.id }, to: map[i.id].map(id => ({ toObjectId: id })) })) });
    }
    return json({ message: 'not found' }, 404);
  };
  return { fetch, log, searches: (object) => log.filter(l => l.path === `/crm/v3/objects/${object}/search`) };
}

// ── an in-memory database with the views' identifier triggers ───────────────

function db(seed = {}) {
  const d = fakeDb({ entity_identifiers: [], entities: [], companies: [], contacts: [], observations: [], relationships: [], ...seed });
  let n = 0;
  const addId = (entityId, kind, value) => {
    if (!value) return;
    const v = String(value).toLowerCase();
    if (d.tables.entity_identifiers.some(i => i.kind === kind && i.value === v && i.status === 'active')) return;
    d.tables.entity_identifiers.push({ workspace_id: WS, entity_id: entityId, kind, value: v, status: 'active' });
  };
  const viewIds = (table, entityId, row) => {
    if (table === 'companies') { addId(entityId, 'domain', row.domain); addId(entityId, 'hubspot_company', row.hubspot_company_id); }
    else { addId(entityId, 'email', row.email); addId(entityId, 'hubspot', row.hubspot_id); }
  };
  const from0 = d.from;
  d.from = (table) => {
    const q = from0(table);
    if (table === 'entity_identifiers') {
      const ins = q.insert;
      q.insert = (v) => ins.call(q, (Array.isArray(v) ? v : [v]).map(r => ({ status: 'active', ...r, value: String(r.value) })));
      return q;
    }
    if (table !== 'companies' && table !== 'contacts') return q;
    const ins = q.insert, upd = q.update, eq = q.eq;
    let idFilter = null;
    q.eq = (c, v) => { if (c === 'id') idFilter = v; return eq.call(q, c, v); };
    q.insert = (v) => {
      const id = `ent-${table}-${++n}`;
      d.tables.entities.push({ id, workspace_id: WS, type: table === 'companies' ? 'company' : 'person' });
      viewIds(table, id, v);
      return ins.call(q, { ...v, id });
    };
    q.update = (v) => {
      const then = q.then;
      q.then = (res, rej) => then.call(q, (out) => { if (idFilter) viewIds(table, idFilter, v); return res(out); }, rej);
      return upd.call(q, v);
    };
    return q;
  };
  return d;
}

/** A workspace that met Acme's CFO and Bob (a personal gmail) through Gmail before HubSpot connected. */
const gmailSeed = () => ({
  entities: [
    { id: 'E_ACME', workspace_id: WS, type: 'company' },
    { id: 'P_ANA', workspace_id: WS, type: 'person' },
    { id: 'P_BOB', workspace_id: WS, type: 'person' },
  ],
  companies: [{ id: 'E_ACME', workspace_id: WS, name: 'Acme Inc', domain: 'acme.com' }],
  contacts: [
    { id: 'P_ANA', workspace_id: WS, email: 'ana@acme.com', first_name: 'Ana' },
    { id: 'P_BOB', workspace_id: WS, email: 'bob@gmail.com', first_name: 'Bob' },
  ],
  entity_identifiers: [
    { workspace_id: WS, entity_id: 'E_ACME', kind: 'domain', value: 'acme.com', status: 'active' },
    { workspace_id: WS, entity_id: 'P_ANA', kind: 'email', value: 'ana@acme.com', status: 'active' },
    { workspace_id: WS, entity_id: 'P_BOB', kind: 'email', value: 'bob@gmail.com', status: 'active' },
  ],
});

async function run(p, d, since = null, options = {}) {
  const hs = fakeHubspot(p);
  const real = globalThis.fetch;
  globalThis.fetch = hs.fetch;
  const log = console.log;
  console.log = () => {};
  try {
    const result = await syncCrmProvider(d, WS, 'hubspot', 'tok', since, { now: NOW, ...options });
    return { result, hs };
  } finally {
    globalThis.fetch = real;
    console.log = log;
  }
}

const idOf = (d, kind, value) => d.tables.entity_identifiers.find(i => i.kind === kind && i.value === value)?.entity_id ?? null;
const dealEntities = (d) => d.tables.entity_identifiers.filter(i => i.kind === 'deal_hubspot').map(i => i.value).sort();

// ── the scope rule, pure ────────────────────────────────────────────────────

test('deal scope: open deals of any age, closed ones only from the last 24 months', () => {
  const groups = hubspotDealScopeGroups({ closedStageIds: ['s_won', 's_lost'], now: NOW });
  assert.deepEqual(groups[0], [{ propertyName: 'dealstage', operator: 'NOT_IN', values: ['s_won', 's_lost'] }]);
  assert.equal(groups[1][0].propertyName, 'closedate');
  assert.equal(groups[1][0].operator, 'GTE');
  assert.equal(new Date(groups[1][0].value).toISOString(), '2024-11-17T12:00:00.000Z');
});

test('deal scope: no stage verdicts read → HubSpot\'s own closed flag', () => {
  assert.deepEqual(hubspotDealScopeGroups({ now: NOW })[0], [{ propertyName: 'hs_is_closed', operator: 'EQ', value: 'false' }]);
});

test('deal scope: only the pipelines a confirmed profile counts; every pipeline otherwise', () => {
  assert.equal(countingPipelineIds(null), null);
  assert.equal(countingPipelineIds({ pipelines: [{ id: 'a', counts: true }, { id: 'b' }] }), null);
  const ids = countingPipelineIds({ pipelines: [{ id: 'a', counts: true }, { id: 'partners', counts: false }] });
  assert.deepEqual(ids, ['a']);
  for (const g of hubspotDealScopeGroups({ countingPipelineIds: ids, now: NOW })) {
    assert.deepEqual(g.at(-1), { propertyName: 'pipeline', operator: 'IN', values: ['a'] });
  }
});

test('closed stages come from the pipelines\' own won/lost metadata', () => {
  const idx = buildStageIndex(portal().pipelines.map(hubspotPipelineToCrm));
  assert.deepEqual(closedStageIdsOf(idx).sort(), ['s_lost', 's_won']);
});

test('a customer is lifecycle customer or carries a customer status; a lead is not', () => {
  assert.equal(isHubspotCustomerCompany({ lifecycle_stage: 'customer', health: {} }), true);
  assert.equal(isHubspotCustomerCompany({ lifecycle_stage: 'lead', health: { 'cs.status': 'client' } }), true);
  assert.equal(isHubspotCustomerCompany({ lifecycle_stage: 'lead', health: {} }), false);
});

// ── connect ─────────────────────────────────────────────────────────────────

test('connect: deals in scope, their companies plus customers, the people on the deals; nothing else', async () => {
  const d = db();
  const { result, hs } = await run(portal(), d);
  assert.deepEqual(result.errors, []);
  // 201 open and 203 won in 2025: in. 202 lost in 2022: out.
  assert.deepEqual(dealEntities(d), ['201', '203']);
  const hsCompanies = d.tables.entity_identifiers.filter(i => i.kind === 'hubspot_company').map(i => i.value).sort();
  // Acme (deals) and Custco (customer). Not Oldco (only an old deal), not Prospect (nothing).
  assert.deepEqual(hsCompanies, ['101', '103']);
  // Ana is on deal 201. Old is only on the 2022 deal; Ran on none; Bob is not in Root yet.
  const hsPeople = d.tables.entity_identifiers.filter(i => i.kind === 'hubspot').map(i => i.value).sort();
  assert.deepEqual(hsPeople, ['301']);
  // Every deal search carries the scope; contacts are never searched without the has-a-deal filter.
  for (const s of hs.searches('deals')) assert.ok(s.body.filterGroups?.length === 2, 'deal search is scoped');
  for (const s of hs.searches('contacts')) {
    assert.ok(s.body.filterGroups.every(g => g.filters.some(f => f.propertyName === 'num_associated_deals')));
  }
  // The roster edge for a person created after their deal was filed.
  const ana = idOf(d, 'hubspot', '301');
  const deal = idOf(d, 'deal_hubspot', '201');
  assert.ok(d.tables.relationships.some(r => r.type === 'stakeholder_of' && r.from_entity_id === ana && r.to_entity_id === deal));
});

test('no HubSpot conversations by default (except rep notes); the switch turns the old path back on', async () => {
  const off = await run(portal(), db());
  for (const o of ['calls', 'emails', 'meetings']) assert.equal(off.hs.searches(o).length, 0, `${o} not read`);
  assert.ok(off.hs.searches('notes').length > 0, 'rep notes always sync by default');
  assert.deepEqual(Object.keys(off.result.engagements), ['notes']);
  const on = await run(portal(), db(), null, { engagements: true });
  assert.equal(on.hs.searches('calls').length > 0, true);
});

test('a note logged on the deal alone lands on the deal\'s account and links to the deal by default (GET-1852)', async () => {
  const p = portal();
  p.notes = [{ id: '951', properties: { hs_timestamp: '2026-10-06T00:00:00Z', hs_note_body: 'Budget frozen until April; call booked for 3 April.', hs_lastmodifieddate: '2026-10-06T00:00:00Z' } }];
  p.assoc['notes/deals'] = { 951: ['201'] };
  const d = db();
  const { result } = await run(p, d, null);
  assert.equal(result.engagements.notes.unattached, 0, 'not dropped');
  assert.equal(result.engagements.notes.logged, 1);
  const acme = idOf(d, 'hubspot_company', '101');
  const obs = d.tables.observations.find((o) => String(o.external_id ?? '').startsWith('hubspot_notes_951_'));
  assert.ok(obs, 'the note is an observation');
  assert.equal(obs.entity_id, acme, 'filed on the account the deal belongs to');
  assert.equal(result.engagements.notes.deal_links, 1, 'and linked to its deal');
});

test('the switch is read from crm_sync_configs.sync_engagements', async () => {
  const d = db({ crm_sync_configs: [{ workspace_id: WS, provider: 'hubspot', sync_engagements: true }] });
  const { hs } = await run(portal(), d);
  assert.ok(hs.searches('calls').length > 0);
});

// ── identity ────────────────────────────────────────────────────────────────

test('identity: Gmail\'s company and person gain the HubSpot ids and fields, never a second record', async () => {
  const d = db(gmailSeed());
  const before = d.tables.entities.filter(e => e.type !== 'deal').length;
  const { result } = await run(portal(), d);
  assert.deepEqual(result.errors, []);
  assert.equal(idOf(d, 'hubspot_company', '101'), 'E_ACME');
  assert.equal(idOf(d, 'hubspot', '301'), 'P_ANA');
  // Bob has a deal in HubSpot (an old one) and is already in Root by email: linked, not imported twice.
  assert.equal(idOf(d, 'hubspot', '304'), 'P_BOB');
  // One new company (Custco), nobody new for Acme, Ana or Bob.
  const after = d.tables.entities.filter(e => e.type !== 'deal' && e.type !== undefined).length;
  assert.equal(after - before, 1);
  assert.equal(d.tables.companies.filter(c => c.domain === 'acme.com').length, 1);
  // CRM fields landed on the existing records.
  assert.ok(d.tables.observations.some(o => o.entity_id === 'P_ANA' && o.property === 'job_title' && o.value === 'CFO'));
  // The deal hangs off the Gmail company.
  const deal = idOf(d, 'deal_hubspot', '201');
  assert.ok(d.tables.relationships.some(r => r.from_entity_id === deal && r.to_entity_id === 'E_ACME' && r.type === 'belongs_to'));
});

// ── incremental ─────────────────────────────────────────────────────────────

test('incremental: the same scope as connect, plus a company that gets its first in-scope deal', async () => {
  const p = portal();
  const d = db();
  await run(p, d);
  // Later: a new open deal on Prospect with Ran on it, and Oldco touched again (still only an old deal).
  p.deals.push({ id: '204', properties: { dealname: 'Prospect pilot', dealstage: 's_open', pipeline: 'default', amount: '300', closedate: '2027-01-01T00:00:00Z', hs_lastmodifieddate: '2026-11-10T00:00:00Z' } });
  p.assoc['deals/companies'][204] = ['104'];
  p.assoc['deals/contacts'][204] = ['303'];
  p.companies.find(c => c.id === '102').properties.hs_lastmodifieddate = '2026-11-10T00:00:00Z';
  p.companies.find(c => c.id === '104').properties.num_associated_deals = '1';
  const { result, hs } = await run(p, d, '2026-11-01T00:00:00Z');
  assert.deepEqual(result.errors, []);
  assert.deepEqual(dealEntities(d), ['201', '203', '204']);
  assert.ok(idOf(d, 'hubspot_company', '104'), 'Prospect came in with its deal');
  assert.equal(idOf(d, 'hubspot_company', '102'), null, 'Oldco stays out');
  assert.ok(idOf(d, 'hubspot', '303'), 'Ran is on an in-scope deal now');
  // Same filter groups as connect, each with the modified-date window added.
  for (const s of hs.searches('deals')) {
    assert.equal(s.body.filterGroups.length, 2);
    for (const g of s.body.filterGroups) assert.ok(g.filters.some(f => f.propertyName === 'hs_lastmodifieddate'));
  }
  for (const o of ['calls', 'emails', 'meetings']) assert.equal(hs.searches(o).length, 0);
  assert.ok(hs.searches('notes').length > 0, 'rep notes sync on incremental runs by default');
});

test('hourly tier: companies and deals (with their people) only', async () => {
  const d = db();
  await run(portal(), d);
  const { hs } = await run(portal(), d, '2026-09-01T00:00:00Z', { tier: 'deals' });
  assert.ok(hs.searches('deals').length > 0);
  assert.ok(hs.searches('companies').length > 0);
  assert.equal(hs.searches('contacts').length, 0, 'no contact refresh search');
  assert.equal(hs.searches('line_items').length + hs.searches('subscriptions').length, 0, 'no commerce');
  assert.equal(hs.log.filter(l => l.path === '/crm/v4/associations/companies/companies/batch/read').length, 0, 'no hierarchy');
});

test('rollup: an incremental run sums every deal on the account, not only the ones it read', async () => {
  const p = portal();
  p.deals.push({ id: '205', properties: { dealname: 'Acme second', dealstage: 's_open', pipeline: 'default', amount: '400', closedate: '2027-02-01T00:00:00Z', hs_lastmodifieddate: '2026-10-02T00:00:00Z' } });
  p.assoc['deals/companies'][205] = ['101'];
  p.assoc['deals/contacts'][205] = [];
  const d = db();
  await run(p, d);
  // Later only deal 201 changes (1000 to 1500); 205 is not read again.
  const deal201 = p.deals.find(x => x.id === '201');
  deal201.properties.amount = '1500';
  deal201.properties.hs_lastmodifieddate = '2026-11-10T00:00:00Z';
  const { result } = await run(p, d, '2026-11-01T00:00:00Z', { tier: 'deals' });
  assert.deepEqual(result.errors, []);
  const acme = idOf(d, 'hubspot_company', '101');
  const values = d.tables.observations.filter(o => o.entity_id === acme && o.property === 'deal_value').map(o => Number(o.value));
  assert.equal(values.at(-1), 1900, 'open pipeline is 1500 + 400, not just the deal this run read');
});

test('re-reading the same record versions writes no duplicate observations', async () => {
  const d = db();
  await run(portal(), d, '2026-09-01T00:00:00Z');
  const first = d.tables.observations.length;
  await run(portal(), d, '2026-09-01T00:00:00Z');
  assert.equal(d.tables.observations.length, first);
});

test('each deal records when the CRM last changed it', async () => {
  const d = db();
  await run(portal(), d);
  const deal = idOf(d, 'deal_hubspot', '201');
  const o = d.tables.observations.find(x => x.entity_id === deal && x.property === 'crm_updated_at');
  assert.equal(o?.value, '2026-10-02T00:00:00Z');
});

// ── cursor ──────────────────────────────────────────────────────────────────

test('cursor: more than 10,000 records stamped with one second no longer freeze it', async () => {
  const p = portal();
  const STAMP = '2026-11-05T00:00:00Z';
  p.companies = Array.from({ length: 10_050 }, (_, i) => ({
    id: String(500000 + i), properties: { name: `Bulk ${i}`, lifecyclestage: 'lead', num_associated_deals: '1', hs_lastmodifieddate: STAMP },
  }));
  const d = db();
  const startedAt = new Date().toISOString();
  const { result, hs } = await run(p, d, '2026-11-01T00:00:00Z', { tier: 'deals' });
  assert.deepEqual(result.truncated, [], 'the instant was swept by id, not left behind');
  assert.ok(hs.searches('companies').some(s => s.body.filterGroups[0].filters.some(f => f.propertyName === 'hs_object_id')));
  const next = crmCursorAfterRun(result, startedAt, { since: '2026-11-01T00:00:00Z' });
  assert.ok(next && next > '2026-11-01T00:00:00Z');
});

test('cursor: clean runs step back for the search index, errors hold, truncated resumes', () => {
  const at = '2026-11-17T12:00:00.000Z';
  assert.equal(crmCursorAfterRun({ errors: [], truncated: [], resumeFrom: null }, at),
    new Date(Date.parse(at) - CRM_CURSOR_OVERLAP_MS).toISOString());
  assert.equal(crmCursorAfterRun({ errors: ['deals: boom'], truncated: [], resumeFrom: null }, at), null);
  assert.equal(crmCursorAfterRun({ errors: ['x'], truncated: [], resumeFrom: null }, at, { requireClean: false }) != null, true);
  assert.equal(crmCursorAfterRun({ errors: [], truncated: ['deals'], resumeFrom: '2026-11-10T00:00:00Z' }, at), '2026-11-10T00:00:00Z');
  // Never behind where the run started from.
  assert.equal(crmCursorAfterRun({ errors: [], truncated: [], resumeFrom: null }, at, { since: '2026-11-17T11:55:00.000Z' }), '2026-11-17T11:55:00.000Z');
});

test('cursor: mixed currencies on one account are a warning, so they cannot hold the cursor (#1012)', async () => {
  const p = portal();
  p.deals.find(x => x.id === '203').properties.deal_currency_code = 'EUR';
  p.deals.find(x => x.id === '201').properties.deal_currency_code = 'USD';
  const { result } = await run(p, db());
  assert.deepEqual(result.errors, []);
  assert.ok(result.warnings.some(w => w.includes('mixed currencies')));
});

// GET-1650: a workspace selling in several currencies needs one figure it can add up. HubSpot keeps it
// as amount_in_home_currency (the amount in the portal's company currency), and returns only the
// properties a search names, so the deal search must name it for the warehouse to hold it.
test('deal searches ask for the currency and the amount in the home currency', async () => {
  const { hs } = await run(portal(), db());
  const searches = hs.searches('deals');
  assert.ok(searches.length > 0);
  for (const s of searches) {
    assert.ok(s.body.properties.includes('deal_currency_code'), 'currency');
    assert.ok(s.body.properties.includes('amount_in_home_currency'), 'amount in the home currency');
  }
});

test('fact ids: same version and value → same id; any change → a new one', () => {
  const a = crmFactExternalId('hubspot', 'deals', '1', 'stage', '2026-10-01', 'Won');
  assert.equal(a, crmFactExternalId('hubspot', 'deals', '1', 'stage', '2026-10-01', 'Won'));
  assert.notEqual(a, crmFactExternalId('hubspot', 'deals', '1', 'stage', '2026-10-02', 'Won'));
  assert.notEqual(a, crmFactExternalId('hubspot', 'deals', '1', 'stage', '2026-10-01', 'Lost'));
  assert.equal(crmFactExternalId('hubspot', 'deals', '1', 'stage', null, 'Won'), null);
});

// ── privacy ─────────────────────────────────────────────────────────────────

function privacyStub({ crmPersonal = [], fail = false } = {}) {
  return {
    from(table) {
      const q = {
        select: () => q, eq: () => q, in: () => q, order: () => q, limit: () => q,
        maybeSingle: async () => (table === 'workspaces' ? { data: { message_content_visibility: 'account' }, error: null } : { data: null, error: null }),
        then: (res) => res({ data: [], error: null }),
      };
      return q;
    },
    rpc(name) {
      if (name === 'crm_personal_contact_ids') {
        return Promise.resolve(fail ? { data: null, error: { message: 'missing function' } }
          : { data: crmPersonal.map(entity_id => ({ entity_id })), error: null });
      }
      return Promise.resolve({ data: [], error: null });
    },
  };
}

test('privacy: a personal contact who sits in HubSpot keeps their conversations private', async () => {
  forgetMessageViewers();
  const v = await loadMessageViewer(privacyStub({ crmPersonal: ['P_BOB'] }), 'w-a', 'u-theo');
  assert.equal(contentOpenOn(v, 'P_BOB'), false, 'the CRM link does not open their messages');
  assert.equal(contentOpenOn(v, 'E_ACME'), true, 'a company record still opens as the workspace chose');
  const bobEmail = { entity_id: 'P_BOB', owner_user_id: 'u-avery', raw: { from: 'bob@gmail.com', to: ['avery@team.example'] } };
  assert.equal(canReadMessage(bobEmail, v), false);
});

test('privacy: a list we cannot read keeps all content with its participants', async () => {
  forgetMessageViewers();
  const v = await loadMessageViewer(privacyStub({ fail: true }), 'w-b', 'u-theo');
  assert.equal(v.contentOpen, undefined);
  assert.equal(contentOpenOn(v, 'E_ACME'), false);
});

test('privacy SQL: CRM people with only free-mail addresses, unless shared by hand or the rules', () => {
  const fn = sqlFunction('crm_personal_contact_ids');
  assert.match(fn, /bool_and\(public\.is_free_email_domain/);
  assert.match(fn, /shared_entity_ids\(p_workspace\)/);
  assert.match(fn, /'hubspot', 'salesforce', 'pipedrive', 'attio', 'crm'/);
});

// ── write-back ──────────────────────────────────────────────────────────────

test('write-back: defaults off in the database, creation off unless turned on', () => {
  const table = sqlStatement('CREATE TABLE public.crm_sync_configs (');
  assert.match(table, /push_activities boolean DEFAULT false,/);
  assert.match(table, /create_in_crm boolean DEFAULT false NOT NULL,/);
  const evt = { activityType: 'meeting_scheduled', rawData: {} };
  assert.equal(evaluateCreateGate({}, evt, {}).allow, false, 'a row without the column creates nothing');
  assert.equal(evaluateCreateGate({ create_in_crm: false }, evt, {}).allow, false);
  assert.equal(evaluateCreateGate({ create_in_crm: true, create_require_icp_fit: false }, evt, {}).allow, true);
});

test('write-back: the push handler stays unregistered in both processes', () => {
  for (const f of ['../../../apps/api/src/index.mjs', '../../../apps/worker/src/index.mjs']) {
    const src = readFileSync(new URL(f, import.meta.url), 'utf8');
    assert.doesNotMatch(src, /^\s*registerCrmPushHandler\(pushActivityToAllCrms\)/m, f);
  }
});

// ── the warehouse's raw layer (GET-1615) ────────────────────────────────────

test('warehouse: every record read lands in crm_raw_records as HubSpot sent it, once per record', async () => {
  const d = db();
  await run(portal(), d);
  const raw = d.tables.crm_raw_records ?? [];
  const deals = raw.filter(r => r.object_type === 'deals').map(r => r.external_id).sort();
  assert.deepEqual(deals, ['201', '203'], 'the deals the scoped search returned, nothing filtered out of scope');
  const d201 = raw.find(r => r.object_type === 'deals' && r.external_id === '201');
  assert.equal(d201.workspace_id, WS);
  assert.equal(d201.provider, 'hubspot');
  assert.ok(d201.properties && typeof d201.properties.dealstage === 'string', 'the properties as HubSpot sent them');
  assert.ok(raw.some(r => r.object_type === 'companies'), 'companies land too');
  // A second run over the same versions upserts on the key: still one row per record.
  await run(portal(), d);
  const again = (d.tables.crm_raw_records ?? []).filter(r => r.object_type === 'deals');
  assert.equal(again.length, 2);
});

test('warehouse: each run is a crm_sync_runs row with its start, end, counts and status', async () => {
  const d = db();
  const { result } = await run(portal(), d, null, { trigger: 'connect' });
  const runs = d.tables.crm_sync_runs ?? [];
  assert.equal(runs.length, 1);
  const [r] = runs;
  assert.equal(r.workspace_id, WS);
  assert.equal(r.provider, 'hubspot');
  assert.equal(r.trigger, 'connect');
  assert.equal(r.status, 'success');
  assert.ok(r.started_at && r.finished_at && r.finished_at >= r.started_at);
  assert.equal(r.counts.deals.fetched, result.deals.fetched);
});

test('warehouse: a database without the tables yet still syncs, and says so once', async () => {
  const d = db();
  const from0 = d.from;
  d.from = (table) => {
    if (table !== 'crm_raw_records' && table !== 'crm_sync_runs' && table !== 'crm_raw_property_history') return from0(table);
    const missing = { data: null, error: { code: '42P01', message: `relation "${table}" does not exist` } };
    const q = { upsert: () => q, insert: () => q, update: () => q, eq: () => q, then: (ok) => Promise.resolve(missing).then(ok) };
    return q;
  };
  const { result } = await run(portal(), d);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(dealEntities(d), ['201', '203'], 'the sync itself is untouched');
  assert.equal(result.warnings.filter(w => w.startsWith('warehouse:')).length, 1);
});
