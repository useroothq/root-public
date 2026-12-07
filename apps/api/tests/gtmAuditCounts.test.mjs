// GET-1677: count mode. The user's own agent runs Root's CRM queries through its connector and sends
// totals and sample ids, never records. The queries must count exactly what the rules count: run over
// the same fixture portal, count mode and records mode agree check for check. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countPlan, validateCounts, countableChecks, NOT_COUNTABLE, FROM_ROOT, SAMPLE_MAX } from '../src/lib/gtmAudit/countPlan.mjs';
import { RULES, runChecks } from '../src/lib/gtmAudit/rules.mjs';
import { runAgentAudit, auditCountPlan, answerGtmAudit, auditSnapshotLoader } from '../src/lib/gtmAudit/index.mjs';
import { readReport, postAgentAudit } from '../src/routes/v2/report.mjs';

const NOW = Date.parse('2026-12-01T09:00:00Z');
const DAY = 86400000;
const ago = (d) => new Date(NOW - d * DAY).toISOString();
const ahead = (d) => new Date(NOW + d * DAY).toISOString();

// ── a fixture portal, in Root's shape ──
let n = 0;
const deal = (o = {}) => ({ id: `d${++n}`, name: `Harborline ${n}`, amount: 10000, pipeline_id: 'p', stage: 'discovery', stage_label: 'Discovery',
  close_date: ahead(30), opened_at: ago(60), owner_id: 'o1', account_id: 'a1', lost_reason: null, archived: false, last_touch_at: ago(3), ...o });
const DEALS = [
  ...Array.from({ length: 12 }, () => deal()),
  deal({ close_date: ago(10) }), deal({ close_date: ago(40) }), deal({ close_date: ago(2), owner_id: null }),
  deal({ amount: null }), deal({ amount: 0 }), deal({ close_date: null }),
  deal({ last_touch_at: null }), deal({ last_touch_at: null, owner_id: null }), deal({ last_touch_at: ago(100) }),
  deal({ stage: 'closed_lost', close_date: ago(30), lost_reason: 'Price' }),
  deal({ stage: 'closed_lost', close_date: ago(60) }), deal({ stage: 'closed_lost', close_date: ago(400) }),
  deal({ stage: 'closed_won', close_date: ago(20) }),
  // Logged at signature: created the day it closed (PROC-04, counted by days_to_close on HubSpot, GET-1721).
  deal({ stage: 'closed_won', close_date: ago(15), opened_at: ago(15) }),
];
const ACCOUNTS = [
  { id: 'a1', name: 'Fernpoint', domain: 'fernpoint.example', owner_id: 'o1' },
  { id: 'a2', name: 'Lumen Labs', domain: null, owner_id: 'o1' },
  { id: 'a3', name: null, domain: 'nameless.example', owner_id: null },
  { id: 'a4', name: 'Harborline', domain: 'harborline.example', owner_id: null },
];
const RECORDS = { as_of: new Date(NOW).toISOString(), source: 'agent_connector', deals: DEALS, accounts: ACCOUNTS, stage_history: [], icp: { written: true, scored: false } };

// ── the same portal as HubSpot holds it, and a HubSpot search over it ──
const TERMINAL = new Set(['closed_won', 'closed_lost']);
const hsDeal = (d) => ({ hs_object_id: d.id, hs_is_closed: String(TERMINAL.has(d.stage)), hs_is_closed_won: String(d.stage === 'closed_won'),
  closedate: d.close_date ? String(Date.parse(d.close_date)) : null, amount: d.amount == null ? null : String(d.amount),
  closed_lost_reason: d.lost_reason, hubspot_owner_id: d.owner_id, notes_last_contacted: d.last_touch_at ? String(Date.parse(d.last_touch_at)) : null, createdate: d.opened_at ? String(Date.parse(d.opened_at)) : null,
  // HubSpot's own field: whole days from create to close, on closed deals.
  days_to_close: TERMINAL.has(d.stage) && d.opened_at && d.close_date ? String(Math.floor((Date.parse(d.close_date) - Date.parse(d.opened_at)) / DAY)) : null });
const hsCompany = (a) => ({ hs_object_id: a.id, name: a.name, domain: a.domain, hubspot_owner_id: a.owner_id });
const PORTAL = { deals: DEALS.map(hsDeal), companies: ACCOUNTS.map(hsCompany) };

function matches(row, f) {
  const v = row[f.propertyName];
  switch (f.operator) {
    case 'EQ': return v != null && String(v) === f.value;
    case 'LT': return v != null && Number(v) < Number(f.value);
    case 'GTE': return v != null && Number(v) >= Number(f.value);
    case 'LTE': return v != null && Number(v) <= Number(f.value);
    case 'NOT_HAS_PROPERTY': return v == null || v === '';
    case 'HAS_PROPERTY': return v != null && v !== '';
    default: throw new Error(`operator ${f.operator} not in the fixture search`);
  }
}
/** HubSpot search: groups ORed, filters inside a group ANDed; an empty body matches everything. */
function search({ object, body }) {
  const rows = PORTAL[object];
  const hit = body.filterGroups.length ? rows.filter(r => body.filterGroups.some(g => g.filters.every(f => matches(r, f)))) : rows;
  return { total: hit.length, results: hit.slice(0, body.limit).map(r => ({ id: r.hs_object_id })) };
}

/** What a user's agent does: run the plan through its connector, send totals and sample ids. */
function agentRuns(plan) {
  const checks = {};
  for (const c of plan.checks) {
    const aff = search(c.affected);
    checks[c.rule_id] = { eligible: search(c.eligible).total, affected: aff.total, sample_ids: aff.results.map(r => r.id) };
  }
  return { crm: plan.crm, as_of: plan.as_of, checks };
}

test('the plan carries queries and titles, never a threshold or a colour', () => {
  const plan = countPlan(RULES, { crm: 'hubspot', now: NOW });
  const text = JSON.stringify(plan);
  assert.doesNotMatch(text, /threshold|yellow|"red"|green|severity/);
  assert.ok(plan.checks.length >= 7);
  for (const c of plan.checks) assert.equal(c.affected.body.limit, SAMPLE_MAX);
  // Every rule is either countable, read from Root, or listed with why not.
  for (const r of RULES) assert.ok(plan.checks.some(c => c.rule_id === r.id) || FROM_ROOT.has(r.id) || plan.not_countable.some(x => x.rule_id === r.id), r.id);
  assert.match(plan.not_countable.find(x => x.rule_id === 'PIPE-06').reason, /stage history/);
});

test('count mode and records mode agree on every countable check (HubSpot)', () => {
  const plan = countPlan(RULES, { crm: 'hubspot', now: NOW });
  const sent = agentRuns(plan);
  const records = new Map(runChecks(RECORDS, { now: NOW }).map(r => [r.id, r]));
  for (const id of Object.keys(sent.checks)) {
    const r = records.get(id);
    assert.deepEqual({ eligible: sent.checks[id].eligible, affected: sent.checks[id].affected }, { eligible: r.eligible, affected: r.affected }, id);
  }
  assert.ok(Object.keys(sent.checks).length >= 7);
  assert.deepEqual(sent.checks['PROC-04'] && [sent.checks['PROC-04'].eligible, sent.checks['PROC-04'].affected], [2, 1], 'PROC-04 is counted on HubSpot');
});

test('Salesforce gets SOQL counts, with a note where Salesforce has no standard field', () => {
  const plan = countPlan(RULES, { crm: 'salesforce', now: NOW });
  for (const c of plan.checks) assert.match(c.eligible + c.affected, /^SELECT COUNT\(\) FROM/);
  assert.match(plan.checks.find(c => c.rule_id === 'PIPE-04').note, /no standard lost-reason field/);
  // SOQL cannot compare two fields, so PROC-04 stays not countable on Salesforce.
  assert.ok(plan.not_countable.some(x => x.rule_id === 'PROC-04'));
});

test('validation: countable checks only, whole numbers, affected never above eligible, five samples', () => {
  const bad = validateCounts({ crm: 'pipedrive', checks: { 'PIPE-06': { eligible: 3, affected: 1 }, 'PIPE-02': { eligible: 2, affected: 5 }, constructor: { eligible: 1, affected: 0 } } }, { now: NOW });
  assert.equal(bad.status, 400);
  assert.deepEqual(bad.body.errors.map(e => e.field), ['crm', 'checks.PIPE-06', 'checks.PIPE-02', 'checks.constructor']);
  const ok = validateCounts({ crm: 'HubSpot', as_of: ahead(5), checks: { 'PIPE-02': { eligible: 10, affected: 3, sample_ids: ['1', '2', '3', '4', '5', '6', '7'] } } }, { now: NOW });
  assert.equal(ok.snapshot.crm, 'hubspot');
  assert.equal(ok.snapshot.as_of, new Date(NOW).toISOString(), 'a date in the future is not trusted');
  assert.equal(ok.snapshot.checks['PIPE-02'].sample_ids.length, 5);
  assert.equal(ok.snapshot.source, 'agent_count');
});

function memoryStore() {
  const s = { kept: [], readings: [] };
  s.store = {
    loadAnswers: async () => [], lastReadingBefore: async () => null, listReadings: async () => [],
    saveReading: async (_s, _w, r) => { s.readings.push(r); },
    keepSnapshot: async (_s, _w, snap) => { s.kept.push(JSON.parse(JSON.stringify(snap))); return `snap-${s.kept.length}`; },
    latestKeptSnapshot: async () => (s.kept.length ? { ...s.kept.at(-1), kept_snapshot_id: `snap-${s.kept.length}` } : null),
    workspaceIcp: async () => ({ written: true }),
  };
  return s;
}

test('the counts are scored, kept with source agent_count, and the rest say not assessed and why', async () => {
  const m = memoryStore();
  const r = await runAgentAudit(null, 'ws', { counts: agentRuns(countPlan(RULES, { crm: 'hubspot', now: NOW })) }, { now: NOW, store: m.store });
  assert.equal(r.status, 200);
  const byId = Object.fromEntries(r.body.results.map(x => [x.id, x]));
  assert.equal(byId['PIPE-02'].status, 'ok');
  assert.equal(byId['PIPE-02'].affected, 3);
  assert.ok(byId['PIPE-02'].rag);
  assert.deepEqual(byId['PIPE-02'].samples.map(x => x.id).length, 3);
  assert.equal(byId['ICP-01'].status, 'ok', 'read from the Brain, not the CRM');
  assert.equal(byId['PIPE-06'].status, 'not_assessed');
  assert.match(byId['PIPE-06'].reason, /^Count mode cannot check this: it needs each deal's stage history/);
  assert.equal(m.kept[0].source, 'agent_count');
  assert.equal(m.kept[0].mode, 'counts');
  assert.ok(!('deals' in m.kept[0]), 'no records are kept, only counts');
  assert.equal(m.readings[0].source, 'agent_count');
  assert.equal(r.body.snapshot.counts.mode, 'counts');
  assert.equal(r.body.kept_snapshot.counts.checks, Object.keys(m.kept[0].checks).length);
});

test('answers re-run on the kept counts when the warehouse is empty', async () => {
  const m = memoryStore();
  await runAgentAudit(null, 'ws', { counts: agentRuns(countPlan(RULES, { crm: 'hubspot', now: NOW })) }, { now: NOW, store: m.store });
  const load = auditSnapshotLoader({ warehouse: async () => ({ source: 'warehouse', deals: [], accounts: [] }), kept: m.store.latestKeptSnapshot });
  const r = await answerGtmAudit(null, 'ws', { answers: [{ question_id: 'Q-FORECAST', choice: 'spreadsheet' }], full: true },
    { now: NOW, load, store: m.store, save: async () => {} });
  assert.equal(r.status, 200);
  assert.equal(r.body.results.find(x => x.id === 'PIPE-02').affected, 3);
  assert.equal(r.body.scorecard.find(a => a.area === 'reporting').rag, 'red');
});

test('GET /v2/report/audit?mode=counts serves the plan; an unknown CRM is refused', async () => {
  const ok = await readReport('audit', { mode: 'counts', crm: 'salesforce' }, { supabase: {}, workspaceId: 'ws', now: NOW });
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.body.params, { mode: 'counts', crm: 'salesforce' });
  assert.ok(ok.body.checks.length);
  assert.equal(auditCountPlan({ crm: 'pipedrive' }).status, 400);
});

test('POST /v2/report/audit with counts is labelled count mode', async () => {
  const counts = agentRuns(countPlan(RULES, { crm: 'hubspot', now: NOW }));
  const r = await postAgentAudit({ counts }, { supabase: {}, workspaceId: 'ws', now: NOW, run: (s, w, b, o) => runAgentAudit(s, w, b, { ...o, store: memoryStore().store }) });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.params, { mode: 'counts' });
});
