// GET-1284: the Pulse search an agent runs over MCP.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchWords, matchesAll, tagWords, wordScore, enoughWords } from '../src/routes/v2/pulse.mjs';
import { normTags } from '../../../packages/core/src/memory/topics.mjs';

test('search words: lower case, two letters or more, prices and names kept', () => {
  assert.deepEqual(searchWords('Day AI pricing'), ['day', 'ai', 'pricing']);
  assert.deepEqual(searchWords('the $199 plan.'), ['$199', 'plan']);
  assert.deepEqual(searchWords('  '), []);
});

test('a point matches only when it holds every word', () => {
  assert.equal(matchesAll('Custom setup only; the $199 plan is gone', searchWords('$199 plan')), true);
  assert.equal(matchesAll('Custom setup only', searchWords('$199 plan')), false);
  assert.equal(matchesAll('anything', []), false);
});

test('a search that names a kind brings that kind (GET-1298)', () => {
  assert.deepEqual(normTags(tagWords('objections')), ['objection']);
  assert.deepEqual(normTags(tagWords('feature asks from agencies')), ['feature_ask']);
  assert.deepEqual(normTags(tagWords('buying signals and churn risks')), ['buying_signal', 'churn_risk']);
  assert.deepEqual(normTags(tagWords('the website')), []);
});

test('two-word kinds read from a search: must-haves, why now, current setup', () => {
  assert.deepEqual(normTags(tagWords('must have')), ['must_have']);
  assert.deepEqual(normTags(tagWords('why now')), ['why_now']);
  assert.deepEqual(normTags(tagWords('pains and goals')), ['pain', 'goal']);
});

// GET-1304: Grok searched "how did Root start OR origin OR began OR founding" and Pulse found nothing.
test('an OR search keeps its subject words and ranks by how many a point holds', () => {
  const w = searchWords('how did Root start OR origin OR began OR founding');
  assert.deepEqual(w, ['root', 'start', 'origin', 'began', 'founding']);
  assert.equal(enoughWords(w), 2);
  assert.equal(wordScore('Root started 28 June, founding the company', w), 3);
  assert.equal(wordScore('Pricing is custom', w), 0);
  assert.equal(enoughWords(['pricing']), 1);
});
