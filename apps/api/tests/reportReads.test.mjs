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
// Schema column check for all tables touched by revenue/workspaceDeals so a nonexistent column (like
// companies.country) throws immediately in tests just as Postgres would in production (GET-1937).
const SCHEMA_COLS = {
  companies: new Set(['id', 'workspace_id', 'name', 'domain', 'location', 'industry']),
  entity_list_rows: new Set(['entity_id', 'workspace_id', 'kind', 'country', 'name']),
  deal_outcomes: new Set(['id', 'workspace_id', 'entity_id', 'deal_id', 'outcome_key', 'outcome', 'opened_at', 'closed_at', 'value_usd', 'features_at', 'country', 'derived_at']),
  observations: new Set(['id', 'workspace_id', 'entity_id', 'property', 'value', 'raw', 'source', 'kind', 'external_id', 'observed_at', 'created_at']),
  claims: new Set(['id', 'workspace_id', 'entity_id', 'property', 'value', 'valid_from', 'invalid_at', 'computed_at', 'source', 'supporting_observation_ids', 'confidence']),
  contacts: new Set(['id', 'workspace_id', 'first_name', 'last_name', 'email', 'photo_url']),
  entities: new Set(['id', 'workspace_id', 'type', 'created_at']),
  relationships: new Set(['id', 'workspace_id', 'from_entity_id', 'to_entity_id', 'type', 'valid_from', 'valid_to']),
  workspaces: new Set(['id', 'focus_country', 'name', 'website']),
  workspace_stages: new Set(['id', 'workspace_id', 'key', 'label', 'canonical', 'sort_order', 'kind']),
  crm_sync_configs: new Set(['id', 'workspace_id', 'provider', 'primary_pipeline_ref', 'auto_sync', 'last_synced_at', 'updated_at']),
  workspace_context_files: new Set(['id', 'workspace_id', 'title', 'kind', 'body', 'folder', 'visibility', 'path', 'created_by', 'updated_by', 'shared_user_ids', 'created_at', 'updated_at']),
};

function fakeSupabase(tables) {
  const from = (table) => {
    const filters = [];
    const orders = [];
    const q = {
      select(cols) {
        const allowed = SCHEMA_COLS[table];
        if (allowed && typeof cols === 'string' && cols.trim() !== '*') {
          for (const raw of cols.split(',')) {
            const col = raw.trim().split(/\s+/)[0];
            if (col && !allowed.has(col)) {
              const msg = `column ${table}.${col} does not exist`;
              (tables.__schemaErrors ??= []).push(msg);
              throw new Error(msg);
            }
          }
        }
        return q;
      },
      eq(c, v) { filters.push((r) => r[c] === v); return q; },
      like(c, pat) { const re = new RegExp('^' + pat.replace(/%/g, '.*') + '$'); filters.push((r) => re.test(String(r[c] ?? ''))); return q; },
      gte(c, v) { filters.push((r) => r[c] != null && String(r[c]) >= String(v)); return q; },
      in(c, vs) { filters.push((r) => vs.includes(r[c])); return q; },
      is(c, v) { filters.push((r) => (r[c] ?? null) === v); return q; },
      or(expr) {
        const parts = String(expr).split(',').map((p) => p.trim());
        filters.push((r) => parts.some((p) => {
          const mEq = /^([^.]+)\.eq\.(.+)$/.exec(p);
          if (mEq) return r[mEq[1]] === mEq[2];
          const mIs = /^([^.]+)\.is\.null$/.exec(p);
          if (mIs) return r[mIs[1]] == null;
          return false;
        }));
        return q;
      },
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

test('GET-1937: revenue report scopes private deals, preserves multi-deal accounts, uses opened_date & entity_list_rows country, includes unlinked open deals, and guards mixed currencies', async () => {
  const W = 'ws-rev';
  const dclaim = (id, entity_id, property, value) => ({ id, workspace_id: W, entity_id, property, value: { value }, invalid_at: null, valid_from: iso(5), computed_at: iso(5) });
  const tables = {
    workspaces: [{ id: W, focus_country: 'US' }],
    deal_outcomes: [
      // Two separate deals at the SAME account (co1), both opened and won inside window: must NOT overwrite each other ($100 + $200 = $300)
      { workspace_id: W, entity_id: 'co1', deal_id: 'deal-w1', outcome_key: 'deal-w1', outcome: 'won', opened_at: iso(20), closed_at: iso(5), value_usd: 100, country: 'US', derived_at: new Date().toISOString() },
      { workspace_id: W, entity_id: 'co1', deal_id: 'deal-w2', outcome_key: 'deal-w2', outcome: 'won', opened_at: iso(18), closed_at: iso(4), value_usd: 200, country: 'US', derived_at: new Date().toISOString() },
      // Hidden private deal: must be excluded from both closed_won and pipeline_created
      { workspace_id: W, entity_id: 'co-priv', deal_id: 'deal-priv-won', outcome_key: 'deal-priv-won', outcome: 'won', opened_at: iso(15), closed_at: iso(3), value_usd: 999, country: 'US', derived_at: new Date().toISOString() },
    ],
    workspace_stages: [],
    entities: [
      { id: 'deal-open-us', workspace_id: W, type: 'deal', created_at: iso(1) },
      { id: 'deal-open-old', workspace_id: W, type: 'deal', created_at: iso(1) },      // imported yesterday, opened 420 days ago!
      { id: 'deal-open-de', workspace_id: W, type: 'deal', created_at: iso(1) },       // foreign country (DE) outside focus_country=US
      { id: 'deal-open-priv', workspace_id: W, type: 'deal', created_at: iso(1) },     // private deal ($700)
      { id: 'deal-open-unlinked', workspace_id: W, type: 'deal', created_at: iso(1) }, // open deal with no company association ($600)
    ],
    observations: [
      { id: 'obs-pub', workspace_id: W, entity_id: 'co1', property: 'interaction.email_received', source: 'gmail', observed_at: iso(2) },
      { id: 'obs-priv', workspace_id: W, entity_id: 'co-priv', property: 'interaction.email_received', source: 'gmail', observed_at: iso(2) },
    ],
    claims: [
      dclaim('u1', 'deal-open-us', 'name', 'US Open'), dclaim('u2', 'deal-open-us', 'status', 'open'), dclaim('u3', 'deal-open-us', 'value', '400'), dclaim('u4', 'deal-open-us', 'opened_date', iso(10)), dclaim('u5', 'deal-open-us', 'currency', 'USD'),
      dclaim('o1', 'deal-open-old', 'name', 'Ancient'), dclaim('o2', 'deal-open-old', 'status', 'open'), dclaim('o3', 'deal-open-old', 'value', '5000'), dclaim('o4', 'deal-open-old', 'opened_date', iso(420)),
      dclaim('f1', 'deal-open-de', 'name', 'Foreign'), dclaim('f2', 'deal-open-de', 'status', 'open'), dclaim('f3', 'deal-open-de', 'value', '600'), dclaim('f4', 'deal-open-de', 'opened_date', iso(10)),
      dclaim('p1', 'deal-open-priv', 'name', 'Private'), dclaim('p2', 'deal-open-priv', 'status', 'open'), dclaim('p3', 'deal-open-priv', 'value', '700'), dclaim('p4', 'deal-open-priv', 'opened_date', iso(10)),
      dclaim('x1', 'deal-open-unlinked', 'name', 'Unlinked'), dclaim('x2', 'deal-open-unlinked', 'status', 'open'), dclaim('x3', 'deal-open-unlinked', 'value', '600'), dclaim('x4', 'deal-open-unlinked', 'opened_date', iso(8)), dclaim('x5', 'deal-open-unlinked', 'currency', 'USD'),
    ],
    relationships: [
      { id: 'r1', workspace_id: W, type: 'belongs_to', from_entity_id: 'deal-open-us', to_entity_id: 'co1', valid_to: null },
      { id: 'r2', workspace_id: W, type: 'belongs_to', from_entity_id: 'deal-open-old', to_entity_id: 'co1', valid_to: null },
      { id: 'r3', workspace_id: W, type: 'belongs_to', from_entity_id: 'deal-open-de', to_entity_id: 'co-de', valid_to: null },
      { id: 'r4', workspace_id: W, type: 'belongs_to', from_entity_id: 'deal-open-priv', to_entity_id: 'co-priv', valid_to: null },
    ],
    companies: [
      { id: 'co1', workspace_id: W, name: 'Acme US', domain: 'acme.us' },
      { id: 'co-de', workspace_id: W, name: 'Berlin Co', domain: 'berlin.de' },
      { id: 'co-priv', workspace_id: W, name: 'Secret Co', domain: 'secret.us' },
    ],
    entity_list_rows: [
      { entity_id: 'co1', workspace_id: W, kind: 'account', country: 'US' },
      { entity_id: 'co-de', workspace_id: W, kind: 'account', country: 'DE' },
      { entity_id: 'co-priv', workspace_id: W, kind: 'account', country: 'US' },
    ],
    contacts: [],
  };

  const scope = { member: 'u1', book: null, hidden: ['co-priv', 'deal-priv-won', 'deal-open-priv'] };
  const p = await buildRevenueReportPayload(fakeSupabase(tables), W, { months: 6, scope });
  assert.deepEqual(tables.__schemaErrors ?? [], [], 'no nonexistent columns queried (even inside catch fallbacks)');
  assert.equal(p.headline.closed_won_usd, 300, 'both co1 wins counted, private $999 excluded');
  assert.equal(p.headline.pipeline_created_usd, 1300, '$100 + $200 won + $400 US open + $600 unlinked open; excludes 420d old, DE foreign, and private $700/$999');
  assert.equal(p.coverage.emails, 1, 'private account email excluded from coverage');

  // Open-only workspace with monetary values must set supports.values_in_usd = true and omit "No deal values" caveat
  const openOnlyTables = { ...tables, deal_outcomes: [] };
  const pOpen = await buildRevenueReportPayload(fakeSupabase(openOnlyTables), W, { months: 6, scope });
  assert.equal(pOpen.headline.pipeline_created_usd, 1000, '$400 US open + $600 unlinked open');
  assert.equal(pOpen.supports.values_in_usd, true);
  assert.ok(!pOpen.provenance.caveats.some(c => /No deal values in the record/.test(c)));

  // Mixed currencies ($400 USD + €30,000 EUR) must NOT be silently summed into 30,400 USD
  const mixedTables = {
    ...openOnlyTables,
    claims: openOnlyTables.claims.map(c => (c.id === 'x5' ? { ...c, value: { value: 'EUR' } } : c.id === 'x3' ? { ...c, value: { value: '30000' } } : c)),
  };
  const pMixed = await buildRevenueReportPayload(fakeSupabase(mixedTables), W, { months: 6, scope });
  assert.equal(pMixed.headline.pipeline_created_usd, null, 'mixed USD+EUR created pipeline withheld instead of summed');
  assert.equal(pMixed.supports.values_in_usd, false);
  assert.ok(pMixed.provenance.caveats.some(c => /EUR/.test(c) && /USD/.test(c)));

  // Closed EUR deal + open USD deal must ALSO guard against cross-currency sums & ratios
  const closedEurTables = {
    ...tables,
    deal_outcomes: [
      { workspace_id: W, entity_id: 'co1', deal_id: 'deal-eur-win', outcome_key: 'deal-eur-win', outcome: 'won', opened_at: iso(15), closed_at: iso(3), value_usd: 30000, country: 'US', derived_at: new Date().toISOString() },
    ],
    claims: [
      ...tables.claims,
      dclaim('eur-c1', 'deal-eur-win', 'currency', 'EUR'),
    ],
  };
  const pClosedEur = await buildRevenueReportPayload(fakeSupabase(closedEurTables), W, { months: 6, scope });
  assert.equal(pClosedEur.headline.pipeline_created_usd, null, 'EUR closed win + USD open deal withheld instead of summed to 30,400');
  assert.equal(pClosedEur.headline.created_to_won_pct, null, 'cross-currency created_to_won_pct withheld');
  assert.equal(pClosedEur.supports.values_in_usd, false);
  assert.ok(pClosedEur.provenance.caveats.some(c => /EUR/.test(c) && /USD/.test(c)));

  // Mixed USD + EUR losses must withhold lost_value_usd and values_in_usd and emit a currency warning
  const mixedLossTables = {
    ...tables,
    entities: [],
    deal_outcomes: [
      { workspace_id: W, entity_id: 'co1', deal_id: 'loss-usd', outcome_key: 'loss-usd', outcome: 'lost', opened_at: iso(40), closed_at: iso(10), value_usd: 100, country: 'US', derived_at: new Date().toISOString() },
      { workspace_id: W, entity_id: 'co1', deal_id: 'loss-eur', outcome_key: 'loss-eur', outcome: 'lost', opened_at: iso(40), closed_at: iso(8), value_usd: 200, country: 'US', derived_at: new Date().toISOString() },
    ],
    claims: [
      dclaim('lc1', 'loss-usd', 'currency', 'USD'),
      dclaim('lc2', 'loss-eur', 'currency', 'EUR'),
    ],
  };
  const pMixedLoss = await buildRevenueReportPayload(fakeSupabase(mixedLossTables), W, { months: 6, scope });
  assert.equal(pMixedLoss.winloss.lost_value_usd, null, 'mixed USD+EUR lost_value_usd withheld');
  assert.equal(pMixedLoss.supports.values_in_usd, false);
  assert.ok(pMixedLoss.provenance.caveats.some(c => /EUR/.test(c) && /USD/.test(c)));

  // Hidden stakeholders on an open deal must NOT inflate stakeholder count or clear single_threaded
  const hiddenRosterTables = {
    ...openOnlyTables,
    relationships: [
      ...openOnlyTables.relationships,
      { id: 'st1', workspace_id: W, type: 'stakeholder_of', from_entity_id: 'p-hid-1', to_entity_id: 'deal-open-us', valid_to: null },
      { id: 'st2', workspace_id: W, type: 'stakeholder_of', from_entity_id: 'p-hid-2', to_entity_id: 'deal-open-us', valid_to: null },
      { id: 'st3', workspace_id: W, type: 'stakeholder_of', from_entity_id: 'p-hid-3', to_entity_id: 'deal-open-us', valid_to: null },
    ],
  };
  const rosterScope = { member: 'u1', book: null, hidden: [...scope.hidden, 'p-hid-1', 'p-hid-2', 'p-hid-3'] };
  const pRoster = await buildRevenueReportPayload(fakeSupabase(hiddenRosterTables), W, { months: 6, scope: rosterScope });
  const usRec = pRoster.recovery.find(r => r.deal_id === 'deal-open-us');
  assert.ok(usRec, 'deal-open-us stays in recovery');
  assert.equal(usRec.stakeholders, 0, '3 hidden contacts do not count as visible stakeholders');
  assert.ok(usRec.flags.includes('single_threaded'), 'hidden contacts do not remove single_threaded flag');

  // Hidden account claims must not supply the fallback account funnel when no CRM deals exist
  const fallbackTables = {
    deal_outcomes: [],
    workspace_stages: [],
    entities: [
      { id: 'co-priv', workspace_id: W, type: 'company' },
    ],
    claims: [
      { id: 'sc1', workspace_id: W, entity_id: 'co-priv', property: 'pipeline_stage', value: 'discovery', valid_from: iso(20), computed_at: iso(20) },
      { id: 'sc2', workspace_id: W, entity_id: 'co-priv', property: 'pipeline_stage', value: 'demo', valid_from: iso(10), computed_at: iso(10) },
    ],
    observations: [
      { id: 'obs-priv', workspace_id: W, entity_id: 'co-priv', property: 'interaction.email_received', source: 'gmail', observed_at: iso(2) },
    ],
    relationships: [],
  };
  const pHiddenFallback = await buildRevenueReportPayload(fakeSupabase(fallbackTables), W, { months: 6, scope: { member: 'u1', book: null, hidden: ['co-priv'] } });
  assert.equal(pHiddenFallback.funnel.length, 0, 'hidden account claims do not build fallback funnel');
  assert.equal(pHiddenFallback.coverage.emails, null, 'hidden account emails do not count in coverage');

  // Single-stage CRM funnel with 8 same-stage Proposal (open -> won) transitions must be preserved
  const singleStageTables = {
    deal_outcomes: [],
    workspace_stages: [],
    entities: Array.from({ length: 8 }, (_, idx) => ({ id: `ss-${idx}`, workspace_id: W, type: 'deal' })),
    observations: Array.from({ length: 8 }, (_, idx) => [
      { id: `so-${idx}-1`, workspace_id: W, entity_id: `ss-${idx}`, property: 'stage', value: 'Proposal', raw: { status: 'open' }, observed_at: iso(15) },
      { id: `so-${idx}-2`, workspace_id: W, entity_id: `ss-${idx}`, property: 'stage', value: 'Proposal', raw: { status: 'won' }, observed_at: iso(5) },
    ]).flat(),
    claims: [],
    relationships: [],
    companies: [],
    contacts: [],
  };
  const pSingle = await buildRevenueReportPayload(fakeSupabase(singleStageTables), W, { months: 6 });
  assert.equal(pSingle.funnel_source, 'crm_deals', 'single-stage CRM funnel with observed transitions is preserved');
  assert.equal(pSingle.supports.funnel, true);
  assert.equal(pSingle.funnel.length, 1);
  assert.equal(pSingle.funnel[0].entered, 8);
  assert.equal(pSingle.funnel[0].advanced, 8);

  // 1,000 decided deals must batch currency claim lookups into chunks of <= 100 UUIDs (PostgREST URL safety)
  const { loadDealCurrencyMap } = await import('@useroothq/core');
  const maxBatchSeen = [];
  const batchMock = {
    from: () => {
      const q = {
        select: () => q, eq: () => q, is: () => q, order: () => q,
        in(_c, vs) { maxBatchSeen.push(vs.length); return q; },
        range: async () => ({ data: [{ entity_id: 'd-0', value: { value: 'EUR' } }], error: null }),
      };
      return q;
    },
  };
  const bigIds = Array.from({ length: 1000 }, (_, i) => `d-${i}`);
  const curMap = await loadDealCurrencyMap(batchMock, W, bigIds);
  assert.equal(maxBatchSeen.length, 10, '1000 deal UUIDs batched into 10 chunks of 100');
  assert.ok(maxBatchSeen.every(n => n <= 100));
  assert.equal(curMap.get('d-0'), 'EUR');
});

test('activityKinds: one HubSpot call on three people counts once', () => {
  const rows = ['p1', 'p2', 'p3'].map((p) => obs('call_made', { entity_id: p, external_id: `hubspot_calls_123_${p}` }));
  rows.push(obs('email_sent', { entity_id: 'p1', external_id: 'gmail_<abc@x>' }), obs('note_added', { entity_id: 'p1' }));
  assert.equal(oneEach(rows).length, 3, 'the call once, the email, the note');
});
