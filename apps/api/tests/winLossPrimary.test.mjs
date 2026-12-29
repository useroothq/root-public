// Win/loss answers "why did we lose" and "who do we lose to" (GET-1837): one main reason per deal that
// did not close, counts that add up to that total, losses by competitor NAME beside how often each is
// mentioned, and a deal that went quiet with no stated reason counted as no decision.
//
// Run: node --test apps/api/tests/winLossPrimary.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildWinLossPayload } from '../src/lib/winLoss.mjs';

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
const W = 'ws';
const lost = (co, extra = {}) => ({ workspace_id: W, entity_id: co, deal_id: `deal-${co}`, outcome: 'lost', opened_at: iso(100), closed_at: iso(10), value_usd: 1000, ...extra });
const note = (id, entity, category, content, daysAgo, metadata = {}) => ({ id, workspace_id: W, entity_id: entity, property: `note.${id}`, value: { category, content, metadata }, invalid_at: null, valid_from: iso(daysAgo) });
const call = (id, entity, daysAgo) => ({ id, workspace_id: W, entity_id: entity, property: 'interaction.meeting_held', source: 'fireflies', observed_at: iso(daysAgo) });
const noLedger = async () => {};

function world() {
  return {
    deal_outcomes: [
      lost('harborline'),                     // Pathmint mentioned early, Halvara chosen at the end
      lost('fernpoint'),                      // an early objection, then silence: no decision
      lost('lumen', { value_usd: 4000 }),     // the budget was cut; the rep logged a competitor
      lost('tidewell', { closed_at: iso(5) }),// Halvara chosen, the extractor left the name out
    ],
    relationships: [],
    observations: [call('c1', 'harborline', 12), call('c2', 'fernpoint', 55), call('c3', 'lumen', 12), call('c4', 'tidewell', 7)],
    claims: [
      note('n1', 'harborline', 'competitor', 'Pathmint came up as an option', 80, { entity: 'Pathmint' }),
      note('n2', 'harborline', 'objection', 'Worried about the rollout time', 85, { status: 'open' }),
      note('n3', 'harborline', 'competitor', 'Going with Halvara for the routing module', 12, { entity: 'Halvara', quote: "We're going with Halvara's module", source_ref: 'call:harborline-final' }),
      note('n4', 'fernpoint', 'objection', 'Asked about the export format', 70, { status: 'open' }),
      note('n5', 'fernpoint', 'competitor', 'Pathmint is on their list too', 75, { entity: 'Pathmint' }),
      note('n6', 'lumen', 'budget', 'The budget was cut after the layoffs, project cancelled', 13, { quote: 'the budget was cut after the layoffs' }),
      note('n7', 'lumen', 'competitor', 'Pathmint sent them a deck', 60, { entity: 'Pathmint' }),
      note('n8', 'tidewell', 'competitor', 'Signed with Halvara last week', 7, { entity: null }),
      { id: 'r1', workspace_id: W, entity_id: 'deal-lumen', property: 'lost_reason_stated', value: { value: 'Lost to competitor' }, invalid_at: null },
    ],
  };
}
const competitorFiles = [
  { path: 'brain/competitors/pathmint.md', title: 'Pathmint', status: 'live', fields: { mentions: 12 } },
  { path: 'brain/competitors/halvara.md', title: 'Halvara', status: 'live', fields: { mentions: 2 } },
];
const read = () => buildWinLossPayload(fakeSupabase(world()), W, { months: 6, viewer: { all: true }, ledger: noLedger, brainFiles: [], competitorFiles });

test('one main reason per deal that did not close, and the counts add up to that total', async () => {
  const p = await read();
  const pr = p.primary_reasons;
  assert.equal(pr.additive, true);
  assert.equal(pr.total, 4);
  assert.equal(pr.reasons.reduce((n, r) => n + r.deals, 0), 4);
  const by = Object.fromEntries(pr.reasons.map((r) => [r.key, r.deals]));
  assert.deepEqual(by, { competitor: 2, no_decision: 1, budget: 1 });
  assert.equal(p.supports.primary_reasons, true);
  // GET-1851: the split names the competitor on its own line and adds up to the total.
  assert.deepEqual(Object.fromEntries(pr.split.map((x) => [x.label, x.deals])), { 'Lost to Halvara': 2, 'No decision: it stalled, or they chose not to decide': 1, 'Budget or price': 1 });
  assert.equal(pr.split.reduce((n, x) => n + x.deals, 0), pr.total);
  assert.ok(p.provenance.caveats.some((c) => /primary_reasons\.split/.test(c)), 'the caveat tells the agent to give the split');
});

test('each deal carries its reason with the quote and the source, newest close first', async () => {
  const p = await read();
  assert.deepEqual(p.deals.map((d) => d.entity_id)[0], 'tidewell', 'the most recent close leads');
  const h = p.deals.find((d) => d.entity_id === 'harborline');
  assert.equal(h.primary_reason.reason_kind, 'competitor');
  assert.equal(h.primary_reason.competitor.name, 'Halvara');
  assert.equal(h.primary_reason.competitor.brain_file, 'brain/competitors/halvara.md');
  assert.equal(h.primary_reason.from, 'live', 'no fact written yet: read live, and it says so');
  assert.equal(h.primary_reason.quote, "We're going with Halvara's module");
  assert.equal(h.primary_reason.source_ref, 'call:harborline-final');
  assert.equal(h.primary_reason.evidence, 'stated', 'every deal says how its reason is known');
  const f = p.deals.find((d) => d.entity_id === 'fernpoint');
  assert.equal(f.primary_reason.reason_kind, 'no_decision', 'went quiet with no stated reason');
  const l = p.deals.find((d) => d.entity_id === 'lumen');
  assert.equal(l.primary_reason.reason_kind, 'budget');
  assert.equal(l.primary_reason.crm_agrees, false, 'the rep logged a competitor; the buyer said the budget was cut');
  assert.equal(l.primary_reason.crm_reason, 'Lost to competitor');
});

test('losses by competitor name, beside how often each is mentioned', async () => {
  const p = await read();
  const rows = Object.fromEntries(p.competitors.losses_by_competitor.map((c) => [c.name, c]));
  assert.equal(rows.Halvara.losses, 2, 'one named by the extractor, one found by its Brain name in the words');
  assert.equal(rows.Halvara.value_usd, 2000);
  assert.equal(rows.Pathmint.losses, 0, 'the most mentioned competitor beat us in none of these');
  assert.equal(rows.Pathmint.mentioned_in_lost_deals, 3);
  assert.equal(rows.Pathmint.brain_mentions, 12);
  assert.equal(rows.Pathmint.brain_file, 'brain/competitors/pathmint.md');
  assert.equal(p.competitors.losses_by_competitor[0].name, 'Halvara', 'ordered by losses, not mentions');
  // GET-1851: each says, in words, what it did to the deals that did not close.
  assert.equal(rows.Pathmint.verdict, 'Came up on 3 lost deals, the main reason on none');
  assert.match(rows.Halvara.verdict, /^The main reason on 2 lost deals/);
  assert.ok(p.provenance.caveats.some((c) => /verdict/.test(c) && /decided none/.test(c)));
});

test('competitorVerdict: losses, mentions only, and a vendor named only on wins', async () => {
  const { competitorVerdict } = await import('../src/lib/winLoss.mjs');
  assert.equal(competitorVerdict(7, 5), 'The main reason on 7 lost deals, named on 5 lost deals');
  assert.equal(competitorVerdict(1, 0), 'The main reason on 1 lost deal');
  assert.equal(competitorVerdict(0, 9), 'Came up on 9 lost deals, the main reason on none');
  assert.equal(competitorVerdict(0, 1), 'Came up on 1 lost deal, the main reason on none');
  assert.equal(competitorVerdict(0, 0), 'Named only on deals we won');
});

test('the caveats lead with the main reasons and keep the mention flags as background', async () => {
  const p = await read();
  assert.ok(p.provenance.caveats.some((c) => /primary_reasons/.test(c) && /add up/.test(c)));
});

test('the report reads the deal.primary_reason fact the daily job wrote, and only groups it', async () => {
  const tables = world();
  // The job decided Fernpoint was lost to Pathmint (its fact), whatever a live read would say.
  tables.claims.push({ id: 'f1', workspace_id: W, entity_id: 'deal-fernpoint', property: 'deal.primary_reason', invalid_at: null,
    value: { outcome: 'lost', reason_kind: 'competitor', reason_label: 'They chose a competitor', basis: 'stated', competitor: { name: 'pathmint', entity_id: null, brain_file: null },
      text: 'Pathmint is on their list too', quote: 'stale words', source_ref: 'call:fernpoint-9', claim_id: 'n5', crm_reason: null, crm_agrees: null } });
  const p = await buildWinLossPayload(fakeSupabase(tables), W, { months: 6, viewer: { all: true }, ledger: noLedger, brainFiles: [], competitorFiles });
  const f = p.deals.find((d) => d.entity_id === 'fernpoint');
  assert.equal(f.primary_reason.from, 'fact');
  assert.equal(f.primary_reason.reason_kind, 'competitor');
  assert.equal(f.primary_reason.competitor.name, 'Pathmint', 'named the way the Brain names it');
  assert.equal(f.primary_reason.quote, null, 'the quote is re-read from its claim for this reader, not the stored copy');
  assert.equal(p.primary_reasons.from_facts, 1);
  assert.equal(p.primary_reasons.read_live, 3);
  const rows = Object.fromEntries(p.competitors.losses_by_competitor.map((c) => [c.name, c.losses]));
  assert.deepEqual([rows.Halvara, rows.Pathmint], [2, 1]);
});

// ── Wins by source (GET-1857): every win in one source, the earliest stated one first ──
test('wins_by_source: stated sources by partner name, a first touch, and no source on record, adding up to the wins', async () => {
  const t = world();
  const won = (co, extra = {}) => ({ workspace_id: W, entity_id: co, deal_id: `deal-${co}`, outcome: 'won', opened_at: iso(100), closed_at: iso(10), value_usd: 20000, ...extra });
  const src = (id, entity, value, daysAgo, quote) => ({ id, workspace_id: W, entity_id: entity, property: 'acquisition_source', kind: 'state', value, observed_at: iso(daysAgo), source_ref: `call:${id}`, raw: { quote } });
  t.deal_outcomes.push(won('kestrel'), won('pinewood'), won('marlow'), won('cobb'), won('quay'));
  t.companies = ['kestrel', 'pinewood', 'marlow', 'cobb', 'quay'].map((id) => ({ id, workspace_id: W, name: id[0].toUpperCase() + id.slice(1) }));
  t.observations.push(
    src('s1', 'kestrel', { channel: 'founder_network', via: 'Dana Reyes' }, 30, 'Kestrel came through people I know'),
    src('s2', 'pinewood', { channel: 'founder_network', via: null }, 30, 'Pinewood too'),
    src('s3', 'marlow', { channel: 'inbound', via: null }, 40, 'they found us'),
    src('s4', 'marlow', { channel: 'partner', via: 'Fernpoint' }, 90, 'Fernpoint sent us Marlow'),
    { id: 'e1', workspace_id: W, entity_id: 'cobb', property: 'interaction.email_sent', observed_at: iso(80) },
    { id: 'e2', workspace_id: W, entity_id: 'cobb', property: 'interaction.email_received', observed_at: iso(70) },
  );
  const p = await buildWinLossPayload(fakeSupabase(t), W, { ledger: noLedger, brainFiles: [], competitorFiles: [] });
  const w = p.wins_by_source;
  assert.equal(w.total, 5);
  assert.equal(w.sources.reduce((n, s) => n + s.wins, 0), 5);
  const by = Object.fromEntries(w.sources.map((s) => [s.key, s]));
  assert.equal(by.founder_network.wins, 2);
  assert.deepEqual(by.founder_network.deals.map((d) => d.name).sort(), ['Kestrel', 'Pinewood']);
  // The earliest statement decides: Fernpoint sent them before they said they found us.
  assert.equal(by['partner:fernpoint'].wins, 1);
  assert.equal(by['partner:fernpoint'].deals[0].quote, 'Fernpoint sent us Marlow');
  assert.equal(by.outbound.first_touch, 1);
  assert.equal(by.unknown.wins, 1);
  assert.equal(w.known, 4);
  assert.equal(p.supports.wins_by_source, true);
  assert.ok(p.provenance.caveats.some((c) => c.includes('wins_by_source')));
});

test('losses show workspace account names even without wins and keep unmatched rows', async () => {
  const tables = world();
  tables.companies = [
    { workspace_id: W, id: 'tidewell', name: 'Tidewell Labs' },
    { workspace_id: 'other', id: 'fernpoint', name: 'Private' },
  ];
  const { deals } = await buildWinLossPayload(fakeSupabase(tables), W, { viewer: { all: true }, ledger: noLedger, brainFiles: [], competitorFiles });
  assert.equal(deals[0].name, 'Tidewell Labs');
  assert.equal(deals.find(d => d.entity_id === 'fernpoint').name, null);
});
