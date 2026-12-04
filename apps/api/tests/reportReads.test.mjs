// GET-269: the revenue report reads conversations by TYPE, leaks open DEALS, and measures silence
// on real touches. In-memory data only — no database.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMeeting, isEmail, isCall, isTouch, oneEach } from '../src/lib/activityKinds.mjs';
import { buildRevenueReportPayload } from '../src/lib/revenueReport.mjs';
import { buildOutcomeLedger } from '../src/lib/outcomeLedger.mjs';
import { buildWinLossPayload, repCause } from '../src/lib/winLoss.mjs';

const obs = (property, extra = {}) => ({ property: `interaction.${property}`, source: 'hubspot', ...extra });

test('activityKinds: a HubSpot call, email and meeting count by type, whatever the source', () => {
  assert.ok(isMeeting(obs('meeting_held')));
  assert.ok(isCall(obs('call_made')));
  assert.ok(isEmail(obs('email_received')));
  assert.ok(!isMeeting(obs('meeting_scheduled')), 'a booking has not happened');
  assert.ok(!isTouch(obs('added_to_campaign')), 'a campaign add is not a touch');
  assert.ok(!isTouch(obs('email_opened')), 'an open pixel is not a touch');
  assert.ok(isTouch(obs('note_added')));
});

// ── A tiny PostgREST stand-in: select/eq/like/gte/in/is/order/range over in-memory rows ──
function fakeSupabase(tables) {
  const from = (table) => {
    const filters = [];
    const orders = [];
    const q = {
      select() { return q; },
      eq(c, v) { filters.push((r) => r[c] === v); return q; },
      like(c, pat) { const re = new RegExp('^' + pat.replace(/%/g, '.*') + '$'); filters.push((r) => re.test(String(r[c] ?? ''))); return q; },
      gte(c, v) { filters.push((r) => r[c] != null && String(r[c]) >= String(v)); return q; },
      in(c, vs) { filters.push((r) => vs.includes(r[c])); return q; },
      is(c, v) { filters.push((r) => (r[c] ?? null) === v); return q; },
      order(c, { ascending = true } = {}) { orders.push([c, ascending]); return q; },
      limit() { return q; },
      range(a, b) { return Promise.resolve({ data: rows().slice(a, b + 1), error: null }); },
      maybeSingle() { return Promise.resolve({ data: rows()[0] ?? null, error: null }); },
      then(res, rej) { return Promise.resolve({ data: rows(), error: null }).then(res, rej); },
      upsert(rows) { (tables.__upserts ??= []).push(...rows); return Promise.resolve({ error: null }); }, delete() { return q; }, insert() { return q; }, update() { return q; }, lt() { return q; }, neq() { return q; },
    };
    const rows = () => {
      let out = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      for (const [c, asc] of [...orders].reverse()) out = [...out].sort((x, y) => (String(x[c] ?? '') < String(y[c] ?? '') ? -1 : String(x[c] ?? '') > String(y[c] ?? '') ? 1 : 0) * (asc ? 1 : -1));
      return out;
    };
    return q;
  };
  return { from, rpc: async () => ({ data: null, error: null }) };
}

const DAY = 86400000;
const iso = (daysAgo) => new Date(Date.now() - daysAgo * DAY).toISOString();

test('revenue report: HubSpot conversations are counted, and open DEALS leak — not people', async () => {
  const W = 'ws';
  const claim = (id, entity_id, property, value) => ({ id, workspace_id: W, entity_id, property, value: { value }, invalid_at: null, valid_from: iso(40), computed_at: iso(40) });
  const tables = {
    deal_outcomes: [{ workspace_id: W, entity_id: 'co1', outcome: 'won', opened_at: iso(60), closed_at: iso(10), value_usd: 1000, derived_at: new Date().toISOString() }],
    workspace_stages: [],
    entities: [{ id: 'deal1', workspace_id: W, type: 'deal' }],
    observations: [
      { id: 'o1', workspace_id: W, entity_id: 'p1', property: 'interaction.call_made', source: 'hubspot', observed_at: iso(5) },
      { id: 'o2', workspace_id: W, entity_id: 'p1', property: 'interaction.email_received', source: 'hubspot', observed_at: iso(4) },
      { id: 'o3', workspace_id: W, entity_id: 'p1', property: 'interaction.meeting_held', source: 'hubspot', observed_at: iso(3) },
      { id: 'o4', workspace_id: W, entity_id: 'p1', property: 'interaction.added_to_campaign', source: 'lemlist', observed_at: iso(1) },
      { id: 's1', workspace_id: W, entity_id: 'deal1', property: 'stage', value: 'Contract Sent', observed_at: iso(20) },
    ],
    claims: [
      claim('c1', 'deal1', 'name', 'Expansion'), claim('c2', 'deal1', 'stage', 'Contract Sent'), claim('c3', 'deal1', 'status', 'open'),
      // A person's own stage claim: must NOT become an open "deal" when CRM deals exist.
      { id: 'c9', workspace_id: W, entity_id: 'p2', property: 'pipeline_stage', value: 'discovery', invalid_at: null, valid_from: iso(30), computed_at: iso(30) },
    ],
    relationships: [
      { id: 'r1', workspace_id: W, type: 'belongs_to', from_entity_id: 'deal1', to_entity_id: 'co1', valid_to: null },
      { id: 'r2', workspace_id: W, type: 'stakeholder_of', from_entity_id: 'p1', to_entity_id: 'deal1', valid_to: null },
      { id: 'r3', workspace_id: W, type: 'works_at', from_entity_id: 'p1', to_entity_id: 'co1', valid_to: null },
    ],
    companies: [{ id: 'co1', workspace_id: W, name: 'Acme', domain: 'acme.example' }],
    contacts: [{ id: 'p1', workspace_id: W, first_name: 'Pat', last_name: 'Lee', email: 'p@acme.example', photo_url: null }],
  };
  const p = await buildRevenueReportPayload(fakeSupabase(tables), W, { months: 6 });

  assert.equal(p.coverage.meetings, 1, 'a HubSpot meeting counts');
  assert.equal(p.coverage.emails, 1, 'a HubSpot email counts');
  assert.equal(p.coverage.calls, 1, 'a HubSpot call counts');

  assert.equal(p.coverage.opportunities_open, 1, 'the one open deal, not the person with a stage claim');
  const leaked = [...p.recovery, ...p.leakage.patterns];
  assert.ok(!JSON.stringify(leaked).includes('p2'), 'a person stage claim never leaks as a deal');
});

test('outcome ledger: two deals at one account closing the same day are two rows, and people\'s calls count', async () => {
  const W = 'ws';
  const close = iso(10);
  const dclaim = (id, entity_id, property, value) => ({ id, workspace_id: W, entity_id, property, value: { value }, invalid_at: null, valid_from: iso(90), computed_at: iso(90) });
  const tables = {
    claims: [
      dclaim('a1', 'dealA', 'status', 'won'), dclaim('a2', 'dealA', 'close_date', close), dclaim('a3', 'dealA', 'value', '5000'), dclaim('a4', 'dealA', 'opened_date', iso(80)),
      dclaim('b1', 'dealB', 'status', 'lost'), dclaim('b2', 'dealB', 'close_date', close), dclaim('b3', 'dealB', 'value', '2000'), dclaim('b4', 'dealB', 'opened_date', iso(70)),
      { id: 'p9', workspace_id: W, entity_id: 'p2', property: 'pipeline_stage', value: 'discovery', invalid_at: null, valid_from: iso(30), computed_at: iso(30) },
    ],
    entities: [{ id: 'dealA', workspace_id: W, type: 'deal' }, { id: 'dealB', workspace_id: W, type: 'deal' }],
    relationships: [
      { id: 'r1', workspace_id: W, type: 'belongs_to', from_entity_id: 'dealA', to_entity_id: 'co1', valid_from: iso(90) },
      { id: 'r2', workspace_id: W, type: 'belongs_to', from_entity_id: 'dealB', to_entity_id: 'co1', valid_from: iso(90) },
      { id: 'r3', workspace_id: W, type: 'works_at', from_entity_id: 'p1', to_entity_id: 'co1', valid_from: iso(95) },
    ],
    observations: [
      { id: 'o1', workspace_id: W, entity_id: 'p1', property: 'interaction.meeting_held', source: 'hubspot', observed_at: iso(40) },
    ],
    deal_outcomes: [],
  };
  await buildOutcomeLedger(W, { supabase: fakeSupabase(tables) });
  const rows = tables.__upserts ?? [];
  assert.equal(rows.length, 2, 'one row per deal');
  assert.deepEqual(rows.map(r => r.outcome_key).sort(), ['dealA', 'dealB']);
  assert.ok(rows.every(r => r.entity_id === 'co1'), 'both still filed on the account');
  const won = rows.find(r => r.outcome_key === 'dealA');
  assert.equal(won.features_at.had_meeting, 'yes', "a meeting filed on the account's person counts");
});

test('win/loss: HubSpot lost reasons map onto our causes', () => {
  assert.equal(repCause('Price/Value'), 'budget');
  assert.equal(repCause('Competition'), 'competitor');
  assert.equal(repCause('Timing'), 'timing');
  assert.equal(repCause('Decision Maker'), 'no_decision_maker');
  assert.equal(repCause('Not An ICP'), 'icp_misfit');
  assert.equal(repCause('Moved house'), 'other');
  assert.equal(repCause(''), null);
});

test('win/loss: the rep-stated reason sits beside the evidence, and a contradiction is surfaced', async () => {
  const W = 'ws';
  const close = iso(10);
  const tables = {
    deal_outcomes: [
      { workspace_id: W, entity_id: 'co1', deal_id: 'dealA', outcome: 'lost', opened_at: iso(60), closed_at: close, value_usd: 1000 },
      { workspace_id: W, entity_id: 'co2', deal_id: 'dealB', outcome: 'lost', opened_at: iso(60), closed_at: close, value_usd: 500 },
    ],
    relationships: [],
    claims: [
      { id: 'r1', workspace_id: W, entity_id: 'dealA', property: 'lost_reason_stated', value: { value: 'Price/Value' }, invalid_at: null },
      { id: 'r2', workspace_id: W, entity_id: 'dealB', property: 'lost_reason_stated', value: { value: 'Timing' }, invalid_at: null },
      // What the record shows on dealA's account: a competitor, not price.
      { id: 'n1', workspace_id: W, entity_id: 'co1', property: 'note.x', value: { category: 'competitor', content: 'They are trialling Acme CRM' }, invalid_at: null, valid_from: iso(30) },
      { id: 'n2', workspace_id: W, entity_id: 'co2', property: 'note.y', value: { category: 'timeline', content: 'Not before Q1' }, invalid_at: null, valid_from: iso(30) },
    ],
    observations: [],
    objection_handlers: [],
  };
  const p = await buildWinLossPayload(fakeSupabase(tables), W, { months: 6, viewer: { all: true } }).catch((e) => { throw e; });
  assert.equal(p.rep_stated.deals_with_reason, 2);
  const budget = p.rep_stated.causes.find((c) => c.key === 'budget');
  assert.equal(budget.contradicted_by_evidence, 1, 'the rep said price, the record says competitor');
  const timing = p.rep_stated.causes.find((c) => c.key === 'timing');
  assert.equal(timing.agrees_with_evidence, 1);
  assert.deepEqual(p.rep_stated.conflicts.map((c) => c.deal_id), ['dealA']);
  // The taxonomy is untouched by what the rep said.
  assert.ok(!p.taxonomy.causes.some((c) => c.key === 'budget'), 'a stated price never becomes an evidence cause');
});

test('activityKinds: one HubSpot call on three people counts once', () => {
  const rows = ['p1', 'p2', 'p3'].map((p) => obs('call_made', { entity_id: p, external_id: `hubspot_calls_123_${p}` }));
  rows.push(obs('email_sent', { entity_id: 'p1', external_id: 'gmail_<abc@x>' }), obs('note_added', { entity_id: 'p1' }));
  assert.equal(oneEach(rows).length, 3, 'the call once, the email, the note');
});
