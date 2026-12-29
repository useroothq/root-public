// The funnel is ONE pipeline's funnel: the scoping rule behind the revenue report.
//
// A CRM with a Sales pipeline and an Expansion pipeline has two ladders, and stage labels
// repeat across them, so pooling every deal's stage walk reports a funnel nobody runs. These
// tests pin the rule (no ref = no filter; other pipeline = dropped; unknown = kept) and show
// the ladder it produces. Pure: no DB, no network.
//
// Run: node --test apps/api/tests/pipelineScope.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scopeToPipeline, latestPipelineIdByDeal, effectivePipelineRef, MIN_SAMPLE } from '../src/lib/pipelineScope.mjs';
import { dealFunnel } from '../src/lib/revenueReport.mjs';

const obs = (entity_id, value, day = 0) => ({
  entity_id, value, observed_at: new Date(Date.UTC(2026, 0, 1 + day)).toISOString(),
});
const walk = (id, labels) => labels.map((label, i) => obs(id, label, i * 3));

// Two pipelines and one deal nobody can place. "Prospecting/Lead" is deliberately the first
// stage of BOTH pipelines, which is the case that merges two funnels into one when nothing
// scopes them.
const primary = [
  ...walk('A', ['Prospecting/Lead', 'Discovery', 'Proposal', 'Closed Won']),
  ...walk('B', ['Prospecting/Lead', 'Discovery', 'Proposal', 'Closed Won']),
  ...walk('C', ['Prospecting/Lead', 'Discovery', 'Closed Lost']),
];
const expansion = [
  ...walk('X', ['Prospecting/Lead', 'Renewal Review', 'Expansion Closed']),
  ...walk('Y', ['Prospecting/Lead', 'Renewal Review']),
];
const unplaced = walk('U', ['Prospecting/Lead', 'Discovery']);
const all = [...primary, ...expansion, ...unplaced];

const byDeal = new Map([['A', 'default'], ['B', 'default'], ['C', 'default'], ['X', 'p2'], ['Y', 'p2']]);
const ids = (rows) => new Set(rows.map((r) => r.entity_id));

test('no primary pipeline means no filter: the input comes back untouched', () => {
  // The behaviour before pipelines had an identity. A workspace that has not synced since,
  // or whose database has not had the column added yet, must read exactly as it always did.
  assert.equal(scopeToPipeline(all, byDeal, null), all);
  assert.equal(scopeToPipeline(all, byDeal, undefined), all);
  assert.equal(scopeToPipeline(all, byDeal, '   '), all);
});

test('a deal in a known, different pipeline is dropped', () => {
  const kept = ids(scopeToPipeline(all, byDeal, 'default'));
  assert.equal(kept.has('X'), false);
  assert.equal(kept.has('Y'), false);
});

test('a deal with no known pipeline is kept, and every one of its rows with it', () => {
  const kept = scopeToPipeline(all, byDeal, 'default').filter((o) => o.entity_id === 'U');
  assert.equal(kept.length, unplaced.length);
  // The same holds when NO deal has a pipeline id at all (the backfill has not run): the
  // scoped set is the whole set, not an empty one.
  assert.equal(scopeToPipeline(all, new Map(), 'default').length, all.length);
});

test('a deal in the primary pipeline is kept', () => {
  const kept = scopeToPipeline(all, byDeal, 'default').filter((o) => byDeal.get(o.entity_id) === 'default');
  assert.equal(kept.length, primary.length);
  // Ids are compared trimmed on both sides, so stray whitespace on either never drops a deal.
  const padded = new Map([['A', ' default '], ['X', 'p2']]);
  assert.deepEqual([...ids(scopeToPipeline(all, padded, 'default '))].sort(), ['A', 'B', 'C', 'U', 'Y']);
});

test('the newest pipeline_id per deal wins, whatever order the rows arrive in', () => {
  const m = latestPipelineIdByDeal([
    obs('A', 'p2', 5),
    obs('A', 'default', 1),
    obs('B', { value: 'default' }, 0), // the wrapped shape older rows carry
    obs('C', '   ', 0),                // blank is not a pipeline
    obs('D', 'p2', 0),
    obs('D', 'default', 0),            // a tie falls to the later row
  ]);
  assert.equal(m.get('A'), 'p2');
  assert.equal(m.get('B'), 'default');
  assert.equal(m.has('C'), false);
  assert.equal(m.get('D'), 'default');
  assert.equal(latestPipelineIdByDeal(null).size, 0);
});

test('dealFunnel on the scoped walks is the primary pipeline\'s ladder, in its own order', () => {
  const pooled = dealFunnel(all);
  const scoped = dealFunnel(scopeToPipeline(all, byDeal, 'default'));

  // Pooled, the Expansion pipeline's stages land in the same ladder and the shared first
  // stage counts every deal from both. That is the funnel nobody runs.
  assert.ok(pooled.rows.some((r) => r.stage === 'Renewal Review'));
  assert.equal(pooled.rows.find((r) => r.stage === 'Prospecting/Lead').entered, 6);
  assert.equal(pooled.deals, 6);

  // Scoped, the ladder is the primary pipeline's own steps, terminal stages excluded, and
  // the unplaced deal counts as primary.
  assert.deepEqual(scoped.rows.map((r) => r.stage), ['Prospecting/Lead', 'Discovery', 'Proposal']);
  assert.deepEqual(scoped.rows.map((r) => r.entered), [4, 4, 2]);
  assert.equal(scoped.deals, 4);
  assert.equal(scoped.moved, 4);
  // Every deal moved on from Prospecting; two of four went on from Discovery (A and B). C was lost there,
  // and a loss is an outcome, not a step forward (GET-1930); U never moved.
  assert.equal(scoped.rows[0].conversion_pct, 100);
  assert.equal(scoped.rows[1].conversion_pct, 50);
});

test('dealFunnel is unchanged by an empty scope: nothing to walk, nothing to rank', () => {
  const empty = dealFunnel(scopeToPipeline(expansion, byDeal, 'default'));
  assert.equal(empty.deals, 0);
  assert.equal(empty.moved, 0);
  assert.deepEqual(empty.rows, []);
});

test('the small-sample threshold is the same number the pipeline stage stats use', () => {
  // The same rule lives in two places: this one and PIPELINE_STATS_MIN_SAMPLE in
  // @useroothq/core db/pipelineStageStats.ts (the worker's intelligence engine had a third copy until GET-1305). Pinned to the literal here rather than imported,
  // because an API test that reaches into the worker tree cannot load in the API container,
  // which copies only apps/api and packages/core.
  assert.equal(MIN_SAMPLE, 8);
});

// GET-1822: HubSpot's built-in `default` pipeline is the recorded primary, but the team sells
// through a pipeline of its own and the default holds no deal. Narrowing to it dropped every deal.
test('a recorded primary with no deal in it gives way to the pipeline the deals are in', () => {
  const byDeal = new Map([['d1', '2809'], ['d2', '2809'], ['d3', '77'], ['d4', ' 2809 ']]);
  assert.deepEqual(effectivePipelineRef(byDeal, 'default'), { ref: '2809', replaced: true });
  // The recorded primary holds a deal: it stays, however few.
  assert.deepEqual(effectivePipelineRef(new Map([['d1', 'default'], ['d2', '2809'], ['d3', '2809']]), 'default'), { ref: 'default', replaced: false });
  // No primary recorded, or no deal with a known pipeline: nothing to decide.
  assert.deepEqual(effectivePipelineRef(byDeal, null), { ref: null, replaced: false });
  assert.deepEqual(effectivePipelineRef(new Map(), 'default'), { ref: 'default', replaced: false });
  // A tie goes to the lower id, whatever the order.
  assert.equal(effectivePipelineRef(new Map([['a', '9'], ['b', '5']]), 'default').ref, '5');
  assert.equal(effectivePipelineRef(new Map([['b', '5'], ['a', '9']]), 'default').ref, '5');
});

test('scoped to the pipeline the deals are in, the funnel is the deals\' ladder and never empty', () => {
  const obs = [];
  const walk = (id, stages) => stages.forEach((st, i) => obs.push({ entity_id: id, value: st, observed_at: `2026-0${i + 1}-01T00:00:00Z` }));
  walk('d1', ['Discovery', 'Demo', 'Closed Won']);
  walk('d2', ['Discovery', 'Demo', 'Proposal', 'Closed Lost']);
  walk('d3', ['Discovery', 'Closed Lost']);
  const byDeal = new Map([['d1', '2809'], ['d2', '2809'], ['d3', '2809']]);
  assert.equal(scopeToPipeline(obs, byDeal, 'default').length, 0, 'the old rule dropped every deal');
  const { ref } = effectivePipelineRef(byDeal, 'default');
  const f = dealFunnel(scopeToPipeline(obs, byDeal, ref));
  assert.deepEqual(f.rows.map(r => [r.stage, r.entered]), [['Discovery', 3], ['Demo', 2], ['Proposal', 1]]);
  assert.ok(!f.rows.some(r => /closed/i.test(r.stage)), 'won and lost are outcomes, not funnel rows');
});
