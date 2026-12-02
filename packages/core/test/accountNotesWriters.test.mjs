// The account page must believe every writer, and exclude only documents.
//
// `listAccountNotes` filtered a person's claims with `source = 'signal_extraction'`. That reads as
// "extracted facts" and actually means "extracted by the worker" — so every other writer was
// defined out of the account page without anyone deciding to:
//
//   fellow / agent   the revenue plugin's `record` — everything the subagent extraction runs filed
//   fellow:health    the call health read
//
// Both produce real extracted facts, correctly filed, in rollup categories. Measured on a pilot
// workspace: hundreds of plugin-written and health facts on people, and more on companies through
// the same filter one layer up in CompanyDetailView. One account showed a handful of a much longer list.
//
// What genuinely belongs off the page is a DOCUMENT — a meeting-notes blob, which would crowd the
// facts out — and a document is exactly what carries `metadata.doc_type`.
// So the test is doc_type, not source.
//
// Run: node --test packages/core/test/accountNotesWriters.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const NOTES = readFileSync(join(here, '..', 'src', 'db', 'notes.ts'), 'utf8');
const COMPANY_VIEW = readFileSync(
  join(here, '..', '..', '..', 'apps', 'frontend', 'src', 'components', 'CompanyDetailView.tsx'), 'utf8');

const listAccountNotes = NOTES.match(/export async function listAccountNotes[\s\S]*?\n\}/);

test('listAccountNotes excludes documents, not non-worker writers', () => {
  assert.ok(listAccountNotes, 'could not find listAccountNotes');
  // Comments in the body mention the old filter on purpose (it is the thing being explained), so
  // assert on the QUERY rather than on the prose around it.
  const code = listAccountNotes[0].replace(/\/\/[^\n]*/g, '');
  assert.match(code, /\.is\('value->metadata->>doc_type', null\)/,
    'it must exclude documents — that is the thing that crowds a page');
  assert.doesNotMatch(code, /\.eq\('value->>source'/,
    'a fact must not have to come from one particular writer to reach the account page');
});

test('the company page filters on documents, not on who wrote the fact', () => {
  const intel = COMPANY_VIEW.match(/const intel = useMemo\([\s\S]*?\);/);
  assert.ok(intel, 'could not find the intel filter');
  assert.match(intel[0], /doc_type/, 'the company page must exclude documents');
  assert.doesNotMatch(intel[0], /"signal_extraction"/,
    'the company page must not hide plugin-written or health-read facts');
});

test('a capped list on the account page says how much it hides', () => {
  // A list sliced to N with a heading that says nothing reads as "there are N". That is the same
  // failure as the get_account 15-fact cap, and it made an account with 24 facts look like one
  // with 6. The three capped Overview lists are gone (GET-792); the facts live on the Profile tab
  // (GET-1170), whose sections show the first few and then name how many more there are.
  const PROFILE = readFileSync(
    join(here, '..', '..', '..', 'apps', 'frontend', 'src', 'components', 'record', 'Profile.tsx'), 'utf8');
  const section = PROFILE.match(/export function DocSection[\s\S]*?\n\}/);
  assert.ok(section, 'could not find DocSection');
  assert.match(section[0], /const shown = all \? lines : lines\.slice\(0, first\)/);
  assert.match(section[0], /lines\.length > first &&/, 'the "more" control shows only when something is hidden');
  assert.match(section[0], /count: lines\.length - first/, 'it must say how many are hidden');
});
