// The semantic layer's guard (GET-1660): it catches a win rate counted outside the registry and
// leaves prose, regex literals, registry calls and marked model statistics alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findingsIn, codeOnly } from '../check-metric-defs.mjs';

const hits = (src) => findingsIn(src).map(f => f.why);

test('a win rate counted by hand is caught, in each shape it was found in', () => {
  assert.equal(hits('const winRate = won + lost > 0 ? Math.round((won / (won + lost)) * 100) : null;').length, 1);
  assert.equal(hits('  win_rate_pct: pct(won.length, closed.length),').length, 1);
  assert.equal(hits('const rate = (xs) => xs.filter(isWon).length / xs.length;').length, 1);
  assert.equal(hits('const r = wins / (wins + losses);').length, 1);
});

test('the registry, prose, regexes and marked statistics pass', () => {
  assert.deepEqual(hits('win_rate_pct: winRate({ won, lost }, settings).value_pct,'), []);
  assert.deepEqual(hits('const isWon = /won|closed[_\\s-]?won/i.test(stage);'), []);
  assert.deepEqual(hits("const s = 'the won/lost mapping';"), []);
  assert.deepEqual(hits('const prompt = `\nconfirm the won/lost mapping\n`;'), []);
  assert.deepEqual(hits('// won / lost so far'), []);
  assert.deepEqual(hits('// metric-ok: a lift ratio\nconst wrNot = winsNotFired / notFired;'), []);
});

test('codeOnly keeps line numbers', () => {
  const src = 'a\n`x\ny`\nb';
  assert.equal(codeOnly(src).split('\n').length, src.split('\n').length);
});
