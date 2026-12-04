// The answer's [n] markers must agree with the panel under it. Both failures here are ones
// a prompt cannot fix, because the model cannot see the source list: it does not know how
// many rows exist, or that a panel is being rendered for it at all.
//
// Run: node --test apps/api/tests/reconcileCitations.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcileCitations } from '../src/lib/playgroundAgent.mjs';
import { citeKey } from '@useroothq/core';

test('a bare NUMBER is no longer a citation and is removed', () => {
  // The model used to number blind, which is how an answer about three of a customer's contacts carried
  // [1][2][3][4] over rows reading "Theo X Lena" and two LinkedIn messages.
  const r = reconcileCitations('Stage is demo [1]. Value is $199 [3].', new Set(['ct7k2']));
  assert.doesNotMatch(r, /\[1\]/);
  assert.doesNotMatch(r, /\[3\]/);
  assert.match(r, /Stage is demo\./);
});

test('a valid token survives; one the turn never produced does not', () => {
  const r = reconcileCitations('Procurement is the blocker [ct7k2]. Value is $199 [czzzz].', new Set(['ct7k2']));
  assert.match(r, /blocker \[ct7k2\]/);
  assert.doesNotMatch(r, /czzzz/);
});

test('the model\'s own footnote list at the tail is stripped', () => {
  const t = `The moat is Terminal plus Workspace [1].

1 insights from Aug 24-Sep 11 calls (Corwin Ashby, Odile Brenner)
2 Odile Brenner, Fireflies call Aug 25
3 Corwin Ashby, Fireflies call Aug 24
4 Ludo Fairweather, Fireflies call Aug 31`;
  const r = reconcileCitations(t, new Set(['ct7k2']));
  assert.doesNotMatch(r, /Fireflies call Aug 25/);
  assert.doesNotMatch(r, /insights from Aug 24/);
});

test('a real numbered list in the body is NOT touched', () => {
  const t = `The two things only you can fix:

1. The positioning split between "one source of truth" and "dashboard".
2. The build-vs-buy objection from your largest deals.

That is where I would start.`;
  assert.equal(reconcileCitations(t, new Set()), t);
});

test('no sources means no markers survive', () => {
  assert.equal(reconcileCitations('He wants better targeting [1].', new Set()), 'He wants better targeting.');
});

test('a markdown link is never mistaken for a citation', () => {
  const t = 'See [1](https://example.com) for detail.';
  assert.equal(reconcileCitations(t, new Set()), t);
});

test('an answer with no markers is returned unchanged', () => {
  const t = 'Want me to draft the follow-up?';
  assert.equal(reconcileCitations(t, new Set(['ct7k2'])), t);
});

test('a RAW REF pasted as a citation is rewritten to its token, not deleted', () => {
  // Observed in production the moment tokens shipped: shown both the ref and the token, the
  // model reached for the ref. This is the one repair that is EXACT — the token is a pure
  // function of the ref, so the marker lands on the row it always meant.
  const ref = 'source://fireflies/01ZZTESTREF00000000000000Q';
  const token = citeKey(ref);
  const r = reconcileCitations(`Odile said "one source of truth" [${ref}].`, new Set([token]));
  assert.ok(r.includes(`[${token}]`), `expected [${token}] in: ${r}`);
  assert.doesNotMatch(r, /source:\/\//);
});

test('a raw ref for a source this turn never read is removed, not rewritten', () => {
  // Rewriting it would manufacture a marker pointing at a row the panel is not drawing.
  const r = reconcileCitations('He said it [source://fireflies/NEVERREAD].', new Set(['ct7k2']));
  assert.doesNotMatch(r, /source:\/\//);
  assert.doesNotMatch(r, /\[c/);
});

test('a root:// account ref is rewritten the same way', () => {
  const ref = 'root://account/abc-123';
  const token = citeKey(ref);
  const r = reconcileCitations(`The deal sits in demo [${ref}].`, new Set([token]));
  assert.ok(r.includes(`[${token}]`), `expected [${token}] in: ${r}`);
});

test('several tokens in one bracket become one marker each, and only valid ones survive (GET-428)', () => {
  // Observed in production: "[cdpx4, cjeus]" reached the reader as literal text.
  const r = reconcileCitations('He wants CS first [ct7k2, czzzz]. And write-back [ct7k2; cab12].', new Set(['ct7k2', 'cab12']));
  assert.match(r, /CS first \[ct7k2\]\./);
  assert.match(r, /write-back \[ct7k2\]\[cab12\]\./);
  assert.doesNotMatch(r, /czzzz|,\s*c/);
});
