// Where a fact was said (GET-1147): the quote's lines found in code, with who said it.
//
// Run: node --test packages/core/test/quoteContext.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { locateQuote, speakerOf } from '../dist/extraction/quoteContext.mjs';

const transcript = [
  'Ren: Thanks for making the time.',
  'Mira Holt: Of course. Quick one on hiring.',
  'Mira Holt: I can connect you with two CROs',
  'in our portfolio, both ran seed-stage teams.',
  'Ren: That would be great.',
  '[00:14:02] Ilan: Let us send the deck tonight.',
].join('\n');

test('a quote spanning a line break is found, with its speaker and the lines around it', () => {
  const at = locateQuote(transcript, '“I can connect you with two CROs in our portfolio”');
  assert.equal(at.line_from, 3);
  assert.equal(at.line_to, 4);
  assert.equal(at.speaker, 'Mira Holt');
  assert.deepEqual(at.around.filter(l => l.hit).map(l => l.n), [3, 4]);
  assert.equal(at.around[0].n, 1);
  assert.equal(at.around.at(-1).n, 6);
});

test('a timestamped label is a speaker; a quote that is not there is null', () => {
  assert.equal(locateQuote(transcript, 'send the deck tonight').speaker, 'Ilan');
  assert.equal(speakerOf('[00:14:02] Ilan: hello'), 'Ilan');
  assert.equal(speakerOf('in our portfolio, both ran'), null);
  assert.equal(locateQuote(transcript, 'we signed yesterday'), null);
  assert.equal(locateQuote(transcript, ''), null);
});
