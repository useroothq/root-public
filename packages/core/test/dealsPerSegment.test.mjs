// GET-1559: closed deals are learned per segment. Each deal is placed in the segment its account was in,
// only on that segment's own evidence, and its suggestion lands in the segment's real file.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { segmentOfDeal, icpDealProposals, DEAL_RULES } from '../dist/brain/learnDeals.mjs';

const sig = (key, weight, rule) => ({ key, label: key, weight, rule, active: true, layer: 'fit' });
const FL = { segment: 'founder-led-5-20', segment_label: 'Founder-led (5-20)' };
const MM = { segment: 'mid-market-20-80', segment_label: 'Mid-market (20-80)' };
const card = [
  sig('fl_size', 10, { feature: 'employee_count', op: '<=', value: 20, ...FL }),
  sig('fl_big', -10, { feature: 'employee_count', op: '>', value: 20, disqualify: true, ...FL }),
  sig('mm_size', 10, { feature: 'employee_count', op: '>=', value: 20, ...MM }),
  sig('mm_big', -10, { feature: 'employee_count', op: '>', value: 80, disqualify: true, ...MM }),
  sig('fintech', -10, { feature: 'industry', op: 'contains_any', value: ['payments'], disqualify: true }),
];

test('a deal goes to the segment its account was in, only on that segment\'s own evidence', () => {
  assert.deepEqual(segmentOfDeal({ employee_count: 12 }, card), { label: 'Founder-led (5-20)', slug: 'founder-led-5-20' });
  assert.deepEqual(segmentOfDeal({ employee_count: 45 }, card), { label: 'Mid-market (20-80)', slug: 'mid-market-20-80' });
  assert.equal(segmentOfDeal({}, card), null, 'nothing known: no segment, never a tie of nothing');
  assert.equal(segmentOfDeal({ employee_count: 400 }, card), null, 'out of every segment');
  assert.equal(segmentOfDeal({ employee_count: 12, industry: 'Payments' }, card), null, 'knocked out');
  assert.equal(segmentOfDeal({ employee_count: 12 }, card.map((s) => ({ ...s, rule: { ...s.rule, segment: undefined } }))), null, 'one-profile scorecard');
});

test('a segment\'s win/loss suggestion goes to its real file, not a file named after its title', () => {
  const n = Math.max(DEAL_RULES.icpDeals, 4);
  const deals = Array.from({ length: n * 2 }, (_, i) => ({
    name: `Harborline ${i}`, outcome: i % 2 ? 'won' : 'lost',
    features: { segment: i < n ? 'Mid-market (20-80 employees)' : 'Founder-led (5-20 employees)', industry: i % 2 ? 'MSP' : 'Agency' },
    segment_path: i < n ? 'brain/icp/mid-market-20-80.md' : 'brain/icp/founder-led-5-20.md',
  }));
  const paths = icpDealProposals({ deals }).map((p) => p.path);
  assert.ok(paths.includes('brain/icp/mid-market-20-80.md'), JSON.stringify(paths));
  assert.ok(!paths.some((p) => /20-80-employees/.test(p)), 'never a new file guessed from the title');
});
