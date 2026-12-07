// Win/loss reads honestly (GET-1815): it builds its own closed-deal list, a deal with nothing on record
// carries no cause, feedback from a customer call is no objection, "Unknown" is no competitor, calls
// before a deal opened count, and the objections come from the GTM Brain.
//
// Run: node --test apps/api/tests/winLossHonest.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { isBrandName, gtmBrain } from '@useroothq/core';
import { buildWinLossPayload, objectionsFromBrain } from '../src/lib/winLoss.mjs';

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
const lost = (co, extra = {}) => ({ workspace_id: W, entity_id: co, deal_id: `deal-${co}`, outcome: 'lost', opened_at: iso(60), closed_at: iso(10), value_usd: 1000, ...extra });
const note = (id, entity, category, content, daysAgo, metadata = {}) => ({ id, workspace_id: W, entity_id: entity, property: `note.${id}`, value: { category, content, metadata }, invalid_at: null, valid_from: iso(daysAgo) });
const call = (id, entity, daysAgo) => ({ id, workspace_id: W, entity_id: entity, property: 'interaction.meeting_held', source: 'fireflies', observed_at: iso(daysAgo) });
const noLedger = async () => {};

function world() {
  return {
    deal_outcomes: [
      lost('silent'),     // nothing on record at all
      lost('talked'),     // a call, no decision-maker named
      lost('customer'),   // only feedback from a call with an existing customer
      lost('vague'),      // a competitor nobody named
      lost('named'),      // a named competitor
      lost('early', { opened_at: iso(30) }),   // the decision-maker was named before the deal opened
    ],
    relationships: [],
    observations: [call('c1', 'talked', 40), call('c2', 'customer', 40), call('c3', 'vague', 40), call('c4', 'named', 40), call('c5', 'early', 50)],
    claims: [
      note('n1', 'customer', 'objection', 'The logo looks small on mobile', 40, { frame_type: 'customer', status: 'open' }),
      note('n2', 'vague', 'competitor', 'Has looked at other tools already', 40, { entity: 'Unnamed tools' }),
      note('n3', 'named', 'competitor', 'Pathmint sent a deck and is cheaper', 40, { entity: 'Pathmint' }),
      note('n4', 'early', 'authority', 'The COO owns the budget and signs', 50),
    ],
  };
}

test('win/loss builds its closed-deal list before it reads it', async () => {
  const tables = world();
  const outcomes = tables.deal_outcomes;
  tables.deal_outcomes = [];
  let built = 0;
  const ledger = async () => { built += 1; tables.deal_outcomes = outcomes; };
  const p = await buildWinLossPayload(fakeSupabase(tables), W, { months: 6, viewer: { all: true }, ledger, brainFiles: [] });
  assert.equal(built, 1);
  assert.equal(p.headline.lost, 6, 'the deals the ledger wrote are read, not 0');
});

test('a deal with nothing on record carries no cause, not even a missing decision-maker', async () => {
  const p = await buildWinLossPayload(fakeSupabase(world()), W, { months: 6, viewer: { all: true }, ledger: noLedger, brainFiles: [] });
  assert.equal(p.taxonomy.no_evidence.deals, 1, 'the silent deal');
  const ndm = p.taxonomy.causes.find((c) => c.key === 'no_decision_maker');
  assert.ok(ndm, 'a deal with calls and no authority fact still shows the gap');
  assert.equal(ndm.deals, 4, 'talked, customer, vague, named: not the silent one, not the early one');
  assert.ok(p.provenance.caveats.some((c) => /1 of 6 deals that did not close have no conversation or fact/.test(c)));
  assert.equal(p.taxonomy.unclassified.deals + p.taxonomy.no_evidence.deals <= 6, true);
});

test('feedback from a call with an existing customer is no objection', async () => {
  const p = await buildWinLossPayload(fakeSupabase(world()), W, { months: 6, viewer: { all: true }, ledger: noLedger, brainFiles: [] });
  assert.ok(!p.taxonomy.causes.some((c) => c.key === 'objection_unresolved'));
  assert.equal(gtmBrain.isSalesObjection({ category: 'objection', frame_type: 'customer' }), false);
  assert.equal(gtmBrain.isSalesObjection({ category: 'objection', frame_type: 'sale' }), true);
  assert.equal(gtmBrain.isSalesObjection({ category: 'objection', frame_type: null }), true, 'an older fact with no frame still counts');
});

test('"Unnamed tools" is a competitor nobody named; Pathmint is named', async () => {
  const p = await buildWinLossPayload(fakeSupabase(world()), W, { months: 6, viewer: { all: true }, ledger: noLedger, brainFiles: [] });
  assert.deepEqual(p.competitors.named.map((c) => c.name), ['Pathmint']);
  assert.equal(p.competitors.unnamed_deals, 1);
  for (const n of ['Unknown', 'unknown', 'Unnamed tools', 'other tools', 'Other', 'Competitor']) assert.equal(isBrandName(n), false, n);
  for (const n of ['Pathmint', 'HubSpot', 'Day AI']) assert.equal(isBrandName(n), true, n);
});

test('what was said before the deal opened counts toward it', async () => {
  const p = await buildWinLossPayload(fakeSupabase(world()), W, { months: 6, viewer: { all: true }, ledger: noLedger, brainFiles: [] });
  const ndm = p.taxonomy.causes.find((c) => c.key === 'no_decision_maker');
  assert.equal(ndm.deals, 4, 'the early deal named its signer 20 days before it opened');
});

const PRICE = `# Objection: Price

The most common objection at Proposal.

## What it sounds like

- "It's more than we budgeted."
- "Pathmint is half that."
- "Can you do better on the number?"

## What works

**Sell the cost of the status quo.** On their numbers, not ours.

## What doesn't work

- Discounting on the first push.
`;

test('the objections come from the GTM Brain, each with the answer that works', async () => {
  const files = [
    { path: 'brain/objections/price.md', title: 'Objection: Price', status: 'live', body: PRICE, fields: {} },
    { path: 'brain/objections/old.md', title: 'Objection: Old', status: 'archived', body: '# Old', fields: {} },
  ];
  const o = objectionsFromBrain(files);
  assert.equal(o.length, 1, 'an archived file is not read');
  assert.equal(o[0].objection, 'Price');
  assert.match(o[0].answer, /Sell the cost of the status quo/);
  assert.ok(!/Discounting/.test(o[0].answer), 'the section stops at the next heading');
  assert.deepEqual(o[0].examples, ['"It\'s more than we budgeted."', '"Pathmint is half that."']);
  const p = await buildWinLossPayload(fakeSupabase(world()), W, { months: 6, viewer: { all: true }, ledger: noLedger, brainFiles: files });
  assert.equal(p.objections[0].objection, 'Price');
  assert.equal(p.supports.objections, true);
});

test('no system skill says metrics is Cloud only', () => {
  const dir = new URL('../src/systemSkills/', import.meta.url);
  for (const name of readdirSync(dir)) {
    let text = '';
    try { text = readFileSync(new URL(`${name}/SKILL.md`, dir), 'utf8'); } catch { continue; }
    assert.ok(!/part of Root Cloud/.test(text), `${name} still says metrics is Cloud only`);
  }
});

test('the Brain never proposes a competitor file for "Unknown"', () => {
  const m = (name, account) => ({ name, ref: `r-${account}`, account, at: iso(5), explicit: true });
  const out = gtmBrain.competitorProposals({ mentions: [m('Unknown', 'a'), m('Unknown', 'b'), m('Pathmint', 'a'), m('Pathmint', 'b')], items: [] });
  assert.deepEqual(out.map((p) => p.title), ['Pathmint']);
});
