// The AI fills a workspace's own fields from a call (GET-1113). Invented names only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillAiFields } from '../src/signals/aiFields.mjs';

const transcript = 'Mara Fenwick: Budget is approved, and we are on HubSpot today.';
const fields = {
  deal: [{ key: 'budget_confirmed', label: 'Budget confirmed', type: 'boolean', options: [] }],
  company: [{ key: 'current_crm', label: 'Current CRM', type: 'select', options: ['Salesforce', 'HubSpot'] }],
};
const records = [
  { ref: 'r1', id: 'deal-1', object: 'deal', name: 'Northwind rollout' },
  { ref: 'r2', id: 'co-1', object: 'company', name: 'Northwind' },
];

test('a call fills the AI fields it answers, each value written once with its quote', async () => {
  const written = [];
  let prompt = null;
  const n = await fillAiFields({ supabase: {}, workspaceId: 'ws', transcript, sourceRef: 'meeting:1' }, {
    loadFields: async () => fields,
    loadRecords: async () => records,
    ask: async (p) => { prompt = p; return JSON.stringify({ values: [
      { record: 'r1', field: 'budget_confirmed', value: true, quote: 'Budget is approved' },
      { record: 'r2', field: 'current_crm', value: 'HubSpot', quote: 'we are on HubSpot today' },
      { record: 'r2', field: 'current_crm', value: 'Salesforce', quote: 'Salesforce' },
    ] }); },
    write: async (...args) => { written.push(args); },
  });
  assert.equal(n, 2);
  assert.match(prompt.system, /record r1/);
  assert.deepEqual(written, [
    ['deal-1', 'field.budget_confirmed', true, 'Budget is approved'],
    ['co-1', 'field.current_crm', 'HubSpot', 'we are on HubSpot today'],
  ]);
});

test('no AI fields: the model is never asked', async () => {
  let asked = false;
  const n = await fillAiFields({ supabase: {}, workspaceId: 'ws', transcript }, {
    loadFields: async () => ({}), loadRecords: async () => records, ask: async () => { asked = true; return ''; }, write: async () => {},
  });
  assert.equal(n, 0);
  assert.equal(asked, false);
});

test('a failure is logged, never thrown', async () => {
  const n = await fillAiFields({ supabase: {}, workspaceId: 'ws', transcript }, {
    loadFields: async () => fields, loadRecords: async () => records, ask: async () => { throw new Error('model down'); }, write: async () => {},
  });
  assert.equal(n, 0);
});
