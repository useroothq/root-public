// The relationship read's test calls (GET-1147): every case is well-formed and covers every
// default group, and the runner scores per person. No model, no keys: the read is faked here;
// `npm run eval:relationship` runs the real one.
//
// Run: node --test apps/worker/tests/relationshipEval.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_EXTRACTION_GROUPS } from '@useroothq/core';
import { RELATIONSHIP_CASES } from '../evals/relationship/cases.mjs';
import { runRelationshipEval, parseArgs } from '../evals/relationship/run.mjs';

const keys = new Set(DEFAULT_EXTRACTION_GROUPS.map(g => g.key));

test('every case is well-formed, invented, and every default group is expected somewhere', () => {
  const ids = new Set();
  for (const c of RELATIONSHIP_CASES) {
    assert.ok(!ids.has(c.id), `duplicate ${c.id}`); ids.add(c.id);
    assert.ok(c.text.length > 50 && c.people.length, c.id);
    for (const p of c.people) {
      assert.ok(p.accept.length && p.accept.every(k => keys.has(k)), `${c.id}: ${p.accept}`);
      if (p.email) assert.match(p.email, /\.example$/, `${c.id}: invented domains only`);
    }
  }
  const expected = new Set(RELATIONSHIP_CASES.flatMap(c => c.people.map(p => p.accept[0])));
  for (const k of keys) assert.ok(expected.has(k), `no case expects ${k}`);
});

test('the runner passes a case only when every person got an acceptable group', async () => {
  const cases = RELATIONSHIP_CASES.filter(c => ['mixed-room', 'friend-turns-to-business'].includes(c.id));
  const out = await runRelationshipEval({
    cases,
    classify: async (c) => ({ verdict: { people: c.id === 'mixed-room' ? ['prospect', 'prospect'] : ['network'], unsure: false } }),
  });
  assert.deepEqual(out.results.map(r => [r.id, r.ok]), [['friend-turns-to-business', true], ['mixed-room', false]]);
  const failing = await runRelationshipEval({ cases: cases.slice(0, 1), classify: async () => { throw new Error('model down'); } });
  assert.equal(failing.results[0].ok, false);
  assert.throws(() => parseArgs(['--minimum']), /unknown flag/);
});
