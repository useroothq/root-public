// A company's facts need somewhere to live, and a meeting needs one row.
//
// Two gaps a real account surfaced. Quarrendon Labs held dozens of facts on the company record. The
// page could show at most a handful of them — six deal fields in the sidebar, then three lists on
// Overview capped at 8, 6 and 6 — and there was no screen anywhere that showed the rest. A PERSON
// has had a category-grouped Intel tab since the beginning; a company never did.
//
// And its Activity feed showed "meeting held" five times for one September review: a four-person
// call is filed once per attendee, then mirrored by HubSpot with its own ids, so one conversation
// renders up to eight times under two icons.
//
// Run: node --test packages/core/test/companyIntelSurface.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const FE = join(here, '..', '..', '..', 'apps', 'frontend', 'src', 'components');
const COMPANY = readFileSync(join(FE, 'CompanyDetailView.tsx'), 'utf8');
const PARTS = readFileSync(join(FE, 'record', 'RecordParts.tsx'), 'utf8');

const PROFILE = readFileSync(join(FE, 'record', 'Profile.tsx'), 'utf8');

test('the company Overview is the brief, carrying every fact', () => {
  // GET-1804: three tabs, Overview · Activity · Org chart, and the Overview IS the brief. It must
  // get the FULL fact set, never a capped slice.
  assert.match(COMPANY, /type Tab = "overview" \| "activity" \| "orgchart";/, 'three tabs: overview, activity, org chart');
  assert.match(COMPANY, /<RecordBrief object="company" [^>]*facts=\{intel\}/,
    'the Overview must render the brief over the whole `intel` list');
  assert.doesNotMatch(COMPANY, /intel\.slice\(/, 'the fact list must not be truncated before it reaches the brief');
});

test('an unknown category lands under Notes instead of disappearing', () => {
  // The person page once lost six categories to an allow-list that only held the taxonomy of the
  // day it was written. On the Profile a category no section takes falls through to Notes.
  assert.match(PROFILE, /SECTION_OF\[intelCatOf\(n\.category\)\] \?\? "notes"/,
    'an unlisted category must fall through to Notes, not vanish');
  const keys = [...PROFILE.match(/const SECTIONS[\s\S]*?\n\];/)[0].matchAll(/key: "([a-z_]+)"/g)].map(m => m[1]);
  assert.equal(keys[keys.length - 1], 'notes', 'Notes, the leftovers, must be the last section');
  // The shared reading order on the deal page still keeps a new category visible.
  const order = PARTS.match(/INTEL_ORDER = \[[\s\S]*?\]/);
  assert.ok(order, 'could not find INTEL_ORDER');
  for (const cat of ['firmographic', 'performance', 'adoption', 'proficiency', 'seasonality', 'staff_change', 'risk_signal', 'expansion_signal']) {
    assert.match(order[0], new RegExp(`"${cat}"`), `${cat} must have a place in the reading order`);
  }
  assert.match(PARTS, /\|\| 99\)/, 'an unlisted category must sort to the tail, not vanish');
  const k = [...order[0].matchAll(/"([a-z_]+)"/g)].map(m => m[1]);
  assert.equal(k[k.length - 1], 'general', '`general` must sort last');
});

// The shipped expression, with its TypeScript annotations removed so it can be evaluated. The
// point is to test the code that actually runs rather than a copy that can drift from it.
const loadMeetingKey = () => {
  const src = PARTS.match(/export const meetingKey =([\s\S]*?);\n\n/);
  assert.ok(src, 'could not find meetingKey');
  const js = src[1].trim().replace(/\(\s*a\s*:\s*any\s*\)\s*:\s*string\s*\|\s*null\s*=>/, '(a) =>');
  return new Function('a', `return (${js})(a);`);
};

test('one meeting is one row, across attendees and across sources', () => {
  assert.match(PARTS, /const key = meetingKey\(a\)/, 'the feed must use it before the id keys');
  const meetingKey = loadMeetingKey();

  const fellow = { activity_type: 'meeting_held', occurred_at: '2026-09-16T17:00:00Z', subject: 'Meeting: Quarrendon Labs | review with Harborline.example' };
  const hubspot = { activity_type: 'meeting_held', occurred_at: '2026-09-16T17:02:00Z', subject: 'Quarrendon Labs | review with Harborline.example' };
  assert.equal(meetingKey(fellow), meetingKey(hubspot),
    'the same call from two sources, two minutes apart, must collapse to one row');

  const other = { activity_type: 'meeting_held', occurred_at: '2026-09-16T17:00:00Z', subject: 'Tallowmere GM | Review' };
  assert.notEqual(meetingKey(fellow), meetingKey(other), 'different meetings at the same time stay separate');

  const later = { activity_type: 'meeting_held', occurred_at: '2026-09-16T19:00:00Z', subject: 'Meeting: Quarrendon Labs | review with Harborline.example' };
  assert.notEqual(meetingKey(fellow), meetingKey(later), 'a recurring meeting on the same day stays separate');
});

test('non-meetings and undated meetings keep their own rows', () => {
  const meetingKey = loadMeetingKey();
  assert.equal(meetingKey({ activity_type: 'email_sent', occurred_at: '2026-09-16T17:00:00Z' }), null,
    'an email must fall through to the message-id key');
  assert.equal(meetingKey({ activity_type: 'meeting_held', occurred_at: null }), null,
    'losing a real conversation to tidy a feed is the wrong trade');
  assert.equal(meetingKey({}), null);
});
