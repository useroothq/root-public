// Describe a change in words (GET-1175): the AI sees the model as it is, answers with a scaffold,
// and only additions get through.
//
// Run: cd apps/api && node --test tests/modelPropose.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { modelBrief, parsePlan, proposeMessages, MAX_PROMPT } from '../src/lib/modelPropose.mjs';

const OBJECTS = [
  { key: 'company', plural: 'Companies', label: 'Company', standard: true, fields: [{ key: 'name', label: 'Name', type: 'text', standard: true }, { key: 'industry', label: 'Industry', type: 'text', standard: true }] },
  { key: 'rocket', plural: 'Rockets', label: 'Rocket', standard: false, fields: [{ key: 'status', label: 'Status', type: 'select', options: ['Active', 'Retired'] }, { key: 'old', label: 'Old', type: 'text', archived_at: 'x' }] },
];
const LINKS = [{ key: 'rocket_manufacturer', from_object: 'rocket', to_object: 'company', label: 'Manufacturer', cardinality: 'one' }];

test('the brief lists objects, their live fields and links, and leaves archived ones out', () => {
  const b = modelBrief(OBJECTS, LINKS);
  assert.match(b, /Companies \(company, built-in\): Name \(text\), Industry \(text\)/);
  assert.match(b, /Rockets \(rocket\): Status \(select: Active \| Retired\)/);
  assert.doesNotMatch(b, /Old/);
  assert.match(b, /rocket → company: Manufacturer \(one\)/);
});

test('the messages carry the brief and the request', () => {
  const { system, user } = proposeMessages('track launch sites', OBJECTS, LINKS);
  assert.match(system, /JSON/);
  assert.match(user, /Rockets \(rocket\)/);
  assert.match(user, /track launch sites/);
});

test('a plan is read from JSON, even inside a code fence, and keeps only what scaffold takes', () => {
  const text = 'Here you go:\n```json\n' + JSON.stringify({
    summary: 'Launch sites with a code and status',
    objects: [{ label: 'Launch site', plural: 'Launch sites', icon: 'map', fields: [{ label: 'Site code', type: 'text', drop_me: 1 }] }],
    fields: [{ object: 'rocket', label: 'Payload (kg)', type: 'number' }],
    links: [{ from: 'launch_site', to: 'rocket', label: 'Rockets', cardinality: 'many' }],
    archive: [{ object: 'rocket', key: 'status' }],
  }) + '\n```';
  const { plan, summary, error } = parsePlan(text);
  assert.equal(error, undefined);
  assert.equal(summary, 'Launch sites with a code and status');
  assert.deepEqual(Object.keys(plan).sort(), ['fields', 'links', 'objects']);
  assert.equal(plan.objects[0].fields[0].drop_me, undefined);
  assert.equal(plan.fields[0].object, 'rocket');
  assert.equal(plan.links[0].cardinality, 'many');
});

test('nothing usable is an error, not an empty change', () => {
  assert.equal(parsePlan('I could not do that.').error, 'no_plan');
  assert.equal(parsePlan('{"objects":[],"fields":[],"links":[]}').error, 'no_plan');
  assert.equal(parsePlan('{"question":"Which object?"}').error, 'no_plan');
});

test('a question back from the AI is passed on', () => {
  const r = parsePlan('{"question":"Should launch sites link to launches or rockets?"}');
  assert.equal(r.question, 'Should launch sites link to launches or rockets?');
});

test('a long request is cut', () => {
  const { user } = proposeMessages('x'.repeat(MAX_PROMPT + 500), OBJECTS, LINKS);
  assert.ok(user.length < MAX_PROMPT + 2000);
});

test('the AI may propose email and phone fields (GET-1217)', () => {
  const { system } = proposeMessages('track vendor contacts', OBJECTS, LINKS);
  assert.match(system, /email/);
  assert.match(system, /phone/);
  const { plan } = parsePlan(JSON.stringify({ fields: [
    { object: 'rocket', label: 'Ops email', type: 'email' },
    { object: 'rocket', label: 'Ops line', type: 'phone' },
  ] }));
  assert.deepEqual(plan.fields.map(f => f.type), ['email', 'phone']);
});
