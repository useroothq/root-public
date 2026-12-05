// The record page reads as one page (GET-1810).
//
// The account and person Overview used to show its briefs through a menu on the left of a
// full-width card: one brief at a time, and a lot of empty width. Now the record's one brief, Where
// it stands, sits on one page in a centred reading column, its topics as sections, and the page ends
// on the account's health.
//
// And a brief's sentences read cleanly: a fact marker is invisible, so the space the writer left
// before it must go too ("now [[f:a]], and" reads "now, and", never "now , and").
//
// Run: node --test packages/core/test/recordBriefPage.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const FE = join(here, '..', '..', '..', 'apps', 'frontend', 'src', 'components');
const read = (...p) => readFileSync(join(FE, ...p), 'utf8');
const BRIEF = read('record', 'RecordBrief.tsx');
const BODY = read('record', 'BriefBody.tsx');

// The shipped function, its annotations removed, so the test runs the code that actually runs.
const tightenFacts = (() => {
  const src = BODY.match(/export function tightenFacts\(line: string\): string \{([\s\S]*?)\n\}/);
  assert.ok(src, 'could not find tightenFacts');
  return new Function('line', src[1]);
})();

test('no space is left where a fact marker sat', () => {
  const strip = (s) => tightenFacts(s).replace(/\[\[f:[^\]]+\]\]/g, '');
  assert.equal(strip('so infosec can start now [[f:a1]], and to offer'), 'so infosec can start now, and to offer');
  assert.equal(strip('without cutting the seat price [[f:a1]].'), 'without cutting the seat price.');
  assert.equal(strip('two runs [[f:a1]] [[f:b2]].'), 'two runs.');
  assert.equal(strip('mid sentence [[f:a1]] and on'), 'mid sentence and on');
  // Chips keep their spacing: only fact markers pull in the space before them.
  assert.equal(tightenFacts('sits with [[p:p3]], who'), 'sits with [[p:p3]], who');
});

test('one brief per record, with nothing trailing it', () => {
  // A topic is a section of Where it stands, never a brief of its own; the page ends on the
  // account's health and its fields (GET-1810).
  assert.doesNotMatch(BRIEF, /<nav\b/, 'the Overview must not list briefs in a side menu');
  assert.match(BRIEF, /written\.find\(\(b\) => b\.key === WHERE_IT_STANDS\)/, 'the page shows the Where it stands brief');
  assert.doesNotMatch(BRIEF, /written\.map\(/, 'topic briefs must not render as briefs of their own');
  assert.doesNotMatch(BRIEF, /allFacts|heardElsewhere|profile\.updated/, 'no All facts, Heard elsewhere or Updated line under the brief');
});

test('every section of a brief is spaced the same', () => {
  assert.match(BODY, /<section key=\{i\} className="min-w-0">/, 'the body is grouped into sections by heading');
  assert.doesNotMatch(BODY, /i > 0 && "pt-3"/, 'no heading-specific padding that makes sections uneven');
});

test('the account and person pages are a centred column', () => {
  for (const f of ['CompanyDetailView.tsx', 'PersonDetailView.tsx']) {
    assert.match(read(f), /<RecordShell narrow>/, `${f} must use the centred reading column`);
  }
  assert.match(read('record', 'RecordLayout.tsx'), /mx-auto flex w-full min-w-0 max-w-\[820px\]/);
});

test('a chip sits on the line instead of below it', () => {
  assert.doesNotMatch(BODY, /translate-y-\[2px\]/, 'the chip must not be pushed below the text');
});
