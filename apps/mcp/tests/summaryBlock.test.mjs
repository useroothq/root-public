// context / get_account lead with the summary and when it was written, and say when facts are
// newer than it (GET-1273). A summary from before the latest call used to sit among the attributes
// with no date, and an agent repeated it as current.
//
// Run: node --test apps/mcp/tests/summaryBlock.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summaryBlock, SUMMARY_PROPS } from '../src/server.js';

const daysAgo = (n) => new Date(Date.now() - n * 86_400_000).toISOString();
const claims = (at) => [
  { property: 'memory_summary', value: 'Rowan Hale runs a two-person agency and wants steadier posting.' },
  ...(at ? [{ property: 'summary_generated_at', value: at }] : []),
  { property: 'first_name', value: 'Rowan' },
];

test('a brief prints first with its date, preferring r.brief over memory_summary', () => {
  const text = summaryBlock(claims(daysAgo(2)), { facts: [{ content: 'old', date: daysAgo(5) }] }).join('\n');
  assert.match(text, /^BRIEF \(as of \w{3} \d{1,2} · 2d ago\):\n  Rowan Hale runs/);
  assert.doesNotMatch(text, /Written before/, 'no warning when no fact is newer');

  const written = summaryBlock(claims(daysAgo(10)), {
    brief: { title: 'Current state', body: 'Harborline is in security review.', refreshed_at: daysAgo(1) },
    facts: [{ content: 'old', date: daysAgo(5) }],
  }).join('\n');
  assert.match(written, /^BRIEF \(as of \w{3} \d{1,2} · 1d ago\):\n  Harborline is in security review\./);
  assert.doesNotMatch(written, /Rowan Hale/);
});

test('facts newer than the summary are counted once each and win where they differ', () => {
  const f = (content, n) => ({ content, date: daysAgo(n) });
  const fresh = f('Revenue plateaued at 10k a month', 1);
  const text = summaryBlock(claims(daysAgo(8)), { current_position: [fresh], facts: [fresh, f('Wants a headline offer', 1), f('Posts on LinkedIn', 20)] }).join('\n');
  assert.match(text, /Written before 2 of the facts below \(newest \w{3} \d{1,2}\): where they differ, the facts are current\./);
});

test('no summary, no section; an undated one says so', () => {
  assert.deepEqual(summaryBlock([{ property: 'first_name', value: 'Rowan' }], {}), []);
  assert.match(summaryBlock(claims(null), {}).join('\n'), /^BRIEF \(undated\):/);
});

test('the summary fields are kept out of ATTRIBUTES', () => {
  for (const p of ['memory_summary', 'summary_generated_at', 'summary_stage']) assert.ok(SUMMARY_PROPS.has(p));
  assert.ok(!SUMMARY_PROPS.has('first_name'));
});
