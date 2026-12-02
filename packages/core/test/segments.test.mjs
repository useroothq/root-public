// GET-1551: an ICP with several segments, each scored on its own rules plus the shared ones, the best wins and
// is named, and one segment's knockout never knocks a lead out of another.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scoreToPrediction, scoreByLayer, bestSegment, scorecardSegments, modelVersion } from '../dist/icp/scorecard.js';
import { brainSegments, headcountRange } from '../dist/brain/read.mjs';
import { readFile, kindOfPath } from '../dist/brain/markdown.mjs';
import { memDb } from './helpers/memDb.mjs';

const sig = (key, weight, rule) => ({ key, label: key, weight, rule, active: true, layer: 'fit' });
const ENT = { segment: 'enterprise', segment_label: 'Enterprise' };
const FL = { segment: 'founder-led', segment_label: 'Founder-led (5-20)' };
// Two segments whose size knockouts are opposite: in one flat list they knock out everyone.
const card = [
  sig('ent_cro', 10, { feature: 'job_title', op: 'contains_any', value: ['chief revenue officer', 'cro'], ...ENT }),
  sig('ent_size', 10, { feature: 'employee_count', op: '>=', value: 1000, ...ENT }),
  sig('ent_too_small', -10, { feature: 'employee_count', op: '<', value: 1000, disqualify: true, ...ENT }),
  sig('fl_founder', 10, { feature: 'job_title', op: 'contains_any', value: ['founder', 'ceo'], ...FL }),
  sig('fl_size', 10, { feature: 'employee_count', op: '<=', value: 20, ...FL }),
  sig('fl_too_big', -10, { feature: 'employee_count', op: '>', value: 80, disqualify: true, ...FL }),
  // Shared by every segment.
  sig('us_ca', 10, { feature: 'country', op: 'in', value: ['us', 'united states', 'ca', 'canada'] }),
  sig('fintech', -10, { feature: 'industry', op: 'contains_any', value: ['fintech', 'payments'], disqualify: true }),
];

test('each lead is scored in the segment it fits, and the result names it', () => {
  const ent = scoreToPrediction({ job_title: 'Chief Revenue Officer', employee_count: 4000, country: 'US' }, card);
  assert.equal(ent.segment, 'enterprise');
  assert.equal(ent.tier, 'tier_1');
  assert.match(ent.reason, /^Enterprise · /);
  const fl = scoreToPrediction({ job_title: 'Founder & CEO', employee_count: 12, country: 'CA' }, card);
  assert.equal(fl.segment, 'founder-led');
  assert.equal(fl.tier, 'tier_1');
  assert.match(fl.reason, /^Founder-led \(5-20\) · /);
});

test('one segment\'s knockout never knocks a lead out of another', () => {
  // 4,000 people trips founder-led's "over 80 is out", and must still be tier 1 as enterprise.
  assert.ok(scoreToPrediction({ job_title: 'CRO', employee_count: 4000, country: 'US' }, card).score > 85);
  // A shared knockout applies everywhere.
  const pay = scoreToPrediction({ job_title: 'CRO', employee_count: 4000, country: 'US', industry: 'Payments' }, card);
  assert.ok(pay.score <= 15 && pay.fit === false);
  assert.equal(pay.segment, null, 'out of every segment, it names none');
  assert.match(pay.reason, /^Excluded/);
  // A 300-person company fits neither segment's size: out of both.
  assert.ok(scoreToPrediction({ job_title: 'CRO', employee_count: 300, country: 'US' }, card).score <= 15);
});

test('a scorecard with no segments scores exactly as before', () => {
  const flat = card.map((s) => ({ ...s, rule: { ...s.rule, segment: undefined, segment_label: undefined } }));
  assert.deepEqual(scorecardSegments(flat), []);
  const p = scoreToPrediction({ job_title: 'CRO', employee_count: 4000, country: 'US' }, flat);
  assert.equal(p.segment, null);
  assert.doesNotMatch(p.reason, / · /);
  const unsegmented = [sig('a', 10, { feature: 'country', op: 'in', value: ['us'] })];
  assert.equal(modelVersion(unsegmented), modelVersion(unsegmented.map((s) => ({ ...s, rule: { ...s.rule } }))), 'fingerprint unchanged without segments');
  assert.notEqual(modelVersion(card), modelVersion(flat), 'segments change the fingerprint');
});

test('the layers read the same segment the score names', () => {
  const l = scoreByLayer({ job_title: 'CRO', employee_count: 4000, country: 'US' }, card);
  assert.ok(l.fit, JSON.stringify(l.layers.fit));
  assert.ok(!l.layers.fit.excluded.length, 'founder-led\'s knockout is not counted against an enterprise lead');
  assert.equal(bestSegment({ job_title: 'CRO', employee_count: 4000 }, card).label, 'Enterprise');
});

test('a segment file in icp/ has fields; core.md does not', () => {
  assert.equal(kindOfPath('brain/icp/enterprise.md'), 'segment');
  assert.equal(kindOfPath('brain/icp/core.md'), 'doc');
  const f = readFile('brain/icp/enterprise.md', '---\ntitle: Enterprise\n---\n\n# Enterprise\n\n## Industries\n\n- Cybersecurity\n- Managed services\n\n## Headcount\n\n1,000 to 10,000\n\n## Countries\n\n- US\n\n## Buyers\n\n- CRO\n\n## Why they buy\n\nScale.\n');
  assert.deepEqual(f.fields.industries, ['Cybersecurity', 'Managed services']);
  assert.equal(f.fields.headcount, '1,000 to 10,000');
  assert.deepEqual(f.fields.buyers, ['CRO']);
});

test('a headcount reads from plain words', () => {
  assert.deepEqual(headcountRange('5-20 employees'), { min: 5, max: 20 });
  assert.deepEqual(headcountRange('1,000 to 10,000'), { min: 1000, max: 10000 });
  assert.deepEqual(headcountRange('1,000+'), { min: 1000, max: Infinity });
  assert.deepEqual(headcountRange('under 50 people'), { min: 0, max: 50 });
  assert.equal(headcountRange('mid-market'), null);
});

test('the segments are every live icp/ file but core.md', async () => {
  const WS = 'ws1';
  const db = memDb({ workspace_context_files: [
    { id: 'c', workspace_id: WS, path: 'brain/icp/core.md', body: '---\ntitle: ICP\n---\n\n# ICP\n\nAll of it.\n' },
    { id: 'e', workspace_id: WS, path: 'brain/icp/enterprise.md', body: '---\ntitle: Enterprise\n---\n\n# Enterprise\n\n## Headcount\n\n1000+\n\nBig companies.\n' },
    { id: 'f', workspace_id: WS, path: 'brain/icp/founder-led-5-20.md', body: '---\ntitle: Founder-led (5-20 employees)\n---\n\n# Founder-led\n\nThe founder sells.\n' },
    { id: 'o', workspace_id: WS, path: 'brain/icp/old.md', body: '---\ntitle: Old\nstatus: archived\n---\n\n# Old\n\nGone.\n' },
  ] });
  const segs = await brainSegments(db, WS);
  assert.deepEqual(segs.map((s) => s.slug).sort(), ['enterprise', 'founder-led-5-20']);
  assert.deepEqual(segs.find((s) => s.slug === 'enterprise').headcount, { min: 1000, max: Infinity });
  assert.deepEqual(segs.find((s) => s.slug === 'founder-led-5-20').headcount, { min: 5, max: 20 }, 'from the title when no field');
});
