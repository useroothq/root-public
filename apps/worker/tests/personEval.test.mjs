// The per-person relationship eval (GET-1159) with the stubbed model, in CI: twenty invented people
// with known answers. Pins the evidence and the pipeline; `node evals/person/run.mjs --live` measures the model.
//
// Run: cd apps/worker && node --test tests/personEval.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runPersonEval } from '../evals/person/run.mjs';
import { PERSON_CASES } from '../evals/person/cases.mjs';

test('twenty invented people, judged once each: accuracy with the stubbed model', async () => {
  assert.equal(PERSON_CASES.length, 20);
  const out = await runPersonEval();
  console.log(`person eval (stubbed model): ${out.passed}/${out.total} (${Math.round(out.accuracy * 100)}%), model asked for ${out.asked}`);
  assert.ok(out.accuracy >= 0.9, out.results.filter(r => !r.ok).map(r => `${r.id}: got ${r.got}`).join('; '));
  assert.ok(out.asked < out.total, 'some people are decided by evidence alone');
});
