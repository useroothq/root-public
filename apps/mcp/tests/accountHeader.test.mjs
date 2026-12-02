// GET-1316: get_account starts with who the record is, and ends with the exact calls that reach what
// the digest left out.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { accountHeader, goDeeperBlock } from '../src/server.js';

const person = {
  type: 'person', entity_id: 'e-1', name: 'Rowan Pike', facts_total: 40,
  claims: { job_title: { value: 'Partner' }, company: { value: 'Harborline' } }, documents: [],
};

test('the header names the person, their role and company, with the id for the next call', () => {
  assert.deepEqual(accountHeader(person), ['PERSON: Rowan Pike — Partner, Harborline', '  id e-1', '']);
  assert.equal(accountHeader({ type: 'person', entity_id: 'e-2', claims: { first_name: { value: 'Iva' } } })[0], 'PERSON: Iva');
  assert.equal(accountHeader({ type: 'company', entity_id: 'c-1', name: 'Harborline', claims: { domain: { value: 'harborline.example' } } })[0],
    'COMPANY: Harborline — harborline.example');
});

test('go deeper gives exact calls, says what was left out, and scopes everything to this record', () => {
  const text = goDeeperBlock(person, { topics: ['Pricing', 'Onboarding'], factsShown: 12 }).join('\n');
  assert.match(text, /28 more facts are on record than shown here: search \{ q: "<what you need>", account: "e-1" \}/);
  assert.match(text, /conversations \{ person: "e-1" \}/);
  assert.match(text, /conversations \{ ref: "<source ref>", find: "<word>" \}/);
  assert.match(text, /search \{ pulse: true, topic: "Pricing" \}/);
  assert.match(text, /search \{ pulse: true, focus: "e-1" \}/);
  const co = goDeeperBlock({ type: 'company', entity_id: 'c-1', facts_total: 3, documents: [{}] }, { factsShown: 3 }).join('\n');
  assert.match(co, /conversations \{ account: "c-1" \}/);
  assert.doesNotMatch(co, /more facts/);
  // No page tool to point at any more (GET-1498): a record's documents are listed, not opened by a call.
  assert.doesNotMatch(co, /read_page/);
  assert.deepEqual(goDeeperBlock({}), []);
});
