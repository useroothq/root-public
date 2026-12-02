// The AI fills a workspace's own fields (GET-1113): only what the call states, typed to the field,
// with words that are really in the transcript. Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildAiFieldsPrompt, parseAiFieldsAnswer, checkAiValue } from '../dist/services/aiFields.mjs';

const transcript = `Mara Fenwick: We have budget approved for this quarter, about 40,000 dollars.
Theo Lind: Great. And you're on Salesforce today?
Mara Fenwick: Yes, Salesforce, and we want to decide by 2026-12-15.`;
const records = [
  { ref: 'r1', object: 'deal', name: 'Northwind rollout' },
  { ref: 'r2', object: 'company', name: 'Northwind' },
];
const fields = {
  deal: [
    { key: 'budget_confirmed', label: 'Budget confirmed', type: 'boolean', description: 'Did they say budget is approved?' },
    { key: 'budget', label: 'Budget', type: 'currency' },
    { key: 'decision_date', label: 'Decision date', type: 'date' },
  ],
  company: [{ key: 'current_crm', label: 'Current CRM', type: 'select', options: ['Salesforce', 'HubSpot', 'Other'] }],
};

test('the prompt lists each record with its fields, options and descriptions', () => {
  const { system, user } = buildAiFieldsPrompt({ records, fields, transcript, title: 'Discovery' });
  assert.match(system, /Deal "Northwind rollout" \(record r1\)/);
  assert.match(system, /budget_confirmed \(Budget confirmed\): true or false\. Did they say budget is approved\?/);
  assert.match(system, /options: Salesforce \| HubSpot \| Other/);
  assert.match(user, /Call: Discovery/);
  assert.match(user, /Transcript:\nMara Fenwick/);
});

test('a record with no AI fields is left out of the prompt', () => {
  const { system } = buildAiFieldsPrompt({ records: [...records, { ref: 'r3', object: 'person', name: 'Mara' }], fields, transcript });
  assert.doesNotMatch(system, /record r3/);
});

test('the answer keeps typed values with real quotes, and drops the rest', () => {
  const answer = JSON.stringify({ values: [
    { record: 'r1', field: 'budget_confirmed', value: 'yes', quote: 'We have budget approved for this quarter' },
    { record: 'r1', field: 'budget', value: '$40,000', quote: 'about 40,000 dollars' },
    { record: 'r1', field: 'decision_date', value: '2026-12-15', quote: 'we want to decide by 2026-12-15' },
    { record: 'r2', field: 'current_crm', value: 'salesforce', quote: "you're on Salesforce today" },
    { record: 'r1', field: 'budget', value: 50000, quote: 'about 40,000 dollars' },          // second value for one field
    { record: 'r2', field: 'current_crm', value: 'Pipedrive', quote: 'Salesforce' },          // not an option (and a repeat)
    { record: 'r1', field: 'decision_date', value: 'soon', quote: 'decide' },                // not a date
    { record: 'r9', field: 'budget', value: 1, quote: 'budget approved' },                    // unknown record
    { record: 'r1', field: 'champion', value: 'Mara', quote: 'Mara Fenwick' },                // unknown field
    { record: 'r2', field: 'current_crm', value: 'HubSpot', quote: 'they love HubSpot' },     // quote never said
  ] });
  const out = parseAiFieldsAnswer(`Here: ${answer}`, { records, fields, transcript });
  assert.deepEqual(out.map(v => [v.ref, v.key, v.value]), [
    ['r1', 'budget_confirmed', true],
    ['r1', 'budget', 40000],
    ['r1', 'decision_date', '2026-12-15'],
    ['r2', 'current_crm', 'Salesforce'],
  ]);
});

test('no JSON, or an empty list, writes nothing', () => {
  assert.deepEqual(parseAiFieldsAnswer('nothing to add', { records, fields, transcript }), []);
  assert.deepEqual(parseAiFieldsAnswer('{"values":[]}', { records, fields, transcript }), []);
});

test('values are checked to their type', () => {
  assert.deepEqual(checkAiValue({ type: 'boolean' }, 'No'), { value: false });
  assert.deepEqual(checkAiValue({ type: 'multi_select', options: ['A', 'B'] }, 'a, b, c'), { value: ['A', 'B'] });
  assert.deepEqual(checkAiValue({ type: 'url' }, 'northwind.example'), { value: 'https://northwind.example' });
  assert.equal(checkAiValue({ type: 'number' }, 'many').error, 'not_a_number');
  assert.equal(checkAiValue({ type: 'text' }, '  ').error, 'empty');
});
