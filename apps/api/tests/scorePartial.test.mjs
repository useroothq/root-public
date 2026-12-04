// The "partial" scoring path — a lead too thin to STAKE (no title/seniority/etc.,
// so scoreAndStake gates it out to protect calibration) still returns a live
// layered read + the enrichment worklist, never a dead blank. Covers the shaper
// shapeLayeredResult over scoreByLayer. Pure — no DB.
//
// Run: node --test apps/api/tests/scorePartial.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreByLayer } from '@useroothq/core/features';
import { shapeLayeredResult } from '../src/lib/icpFit.mjs';
import { normalizeScoreAttributes, scoreFeaturesInline } from '../src/lib/scoreIdentifier.mjs';

const sig = (key, weight, rule, layer) => ({
  id: key, workspace_id: 'w', key, label: key, weight, rule,
  coverage: 0, added_in: null, active: true, layer, created_at: '', updated_at: '',
});
const CATALOG = [
  sig('b2b_saas', 8, { feature: 'company_type', op: '==', value: 'b2b_saas' }, 'fit'),
  sig('friction', 12, { feature: 'signal.friction', op: 'scaled' }, 'pain'),
  sig('hiring', 8, { feature: 'signal.hiring', op: 'scaled' }, 'intent'),
];

test('thin lead (no title) still resolves Fit/Pain from company + keywords, with a worklist', () => {
  const r = shapeLayeredResult(scoreByLayer({ company_type: 'b2b_saas', 'signal.friction': 7 }, CATALOG));
  assert.ok(r.layers.fit > 0, 'Fit resolved from company_type');
  assert.ok(r.layers.pain > 0, 'Pain resolved from the friction keyword');
  assert.equal(r.layers.intent, undefined, 'Intent unknown → not present');
  assert.deepEqual([...r.missing].sort(), ['ability', 'intent']);
  assert.ok(r.play && /enrich/.test(r.play));
  assert.ok(r.priority > 0);
});

test('genuinely empty lead → no layers, full worklist, points at Fit first', () => {
  const r = shapeLayeredResult(scoreByLayer({}, CATALOG));
  assert.equal(Object.keys(r.layers).length, 0);
  assert.equal(r.priority, null);
  assert.deepEqual([...r.missing].sort(), ['ability', 'fit', 'intent', 'pain']);
  assert.match(r.play, /fit/i);
});

// ── cold-lead inline attributes (a row not in Root) ──
test('normalizeScoreAttributes maps LinkedIn-shaped input to feature keys', () => {
  const f = normalizeScoreAttributes({ title: 'Head of Sales', size: 40, type: 'b2b_saas', headline: 'scaling outbound, fragmented stack' });
  assert.equal(f.job_title, 'Head of Sales');       // title → job_title
  assert.equal(f.employee_count, 40);                // size → employee_count
  assert.equal(f.company_type, 'b2b_saas');          // type → company_type
  assert.equal(f.keywords, 'scaling outbound, fragmented stack'); // headline → keywords
});

test('empty / junk attributes normalize to null (nothing to score)', () => {
  assert.equal(normalizeScoreAttributes(null), null);
  assert.equal(normalizeScoreAttributes({}), null);
  assert.equal(normalizeScoreAttributes({ nonsense: 1 }), null);
});

test('cold lead: normalized attributes score Fit + Pain inline', () => {
  const PAIN = [...CATALOG, sig('friction_kw', 10, { feature: 'keywords', op: 'contains_any', value: ['fragmented', 'manual crm'] }, 'pain')];
  const f = normalizeScoreAttributes({ type: 'b2b_saas', headline: 'we have a fragmented stack' });
  const r = shapeLayeredResult(scoreByLayer(f, PAIN));
  assert.ok(r.layers.fit > 0, 'Fit from company_type');
  assert.ok(r.layers.pain > 0, 'Pain from the keyword match on the headline');
});

// ── batch atom (external list, loaded model, in memory) ──
test('scoreFeaturesInline: scored + persisted:false, carries layered', () => {
  const f = normalizeScoreAttributes({ company_type: 'b2b_saas', 'signal.friction': 8 });
  const r = scoreFeaturesInline(f, CATALOG);
  assert.equal(r.scored, true);
  assert.equal(r.source, 'inline');
  assert.equal(r.persisted, false);
  assert.ok(typeof r.icp.score === 'number');
  assert.ok(r.layered && Array.isArray(r.layered.missing));
});

test('scoreFeaturesInline: null attributes / no model degrade gracefully', () => {
  assert.equal(scoreFeaturesInline(null, CATALOG).reason, 'no_attributes');
  assert.equal(scoreFeaturesInline({ company_type: 'b2b_saas' }, []).reason, 'no_model');
});

test('batch shape: map over leads echoes ref, scores each independently', () => {
  // mirrors scoreLeadsInline's per-lead work without the DB
  const leads = [
    { ref: 'row-1', company_type: 'b2b_saas', 'signal.friction': 9 },
    { ref: 'row-2', nonsense: true },
  ];
  const out = leads.map((lead) => {
    const ref = lead.ref;
    const features = normalizeScoreAttributes(lead);
    return { ref, ...scoreFeaturesInline(features, CATALOG) };
  });
  assert.equal(out[0].ref, 'row-1');
  assert.equal(out[0].scored, true);
  assert.ok(out[0].layered.layers.fit > 0);
  assert.equal(out[1].ref, 'row-2');
  assert.equal(out[1].scored, false);          // nothing scoreable → not scored, no write
});
