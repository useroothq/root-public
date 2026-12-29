import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  FOLDERS,
  kindOfPath,
  mergeSemanticGroups,
  painPointProposals,
  productFeedbackProposals,
  customerLanguageProposals,
} from '../dist/brain/index.mjs';

test('Brain default FOLDERS include pain-points, product-feedback, customer-language, and reports', () => {
  const keys = FOLDERS.map((f) => f.key);
  for (const k of ['objections', 'competitors', 'pain-points', 'product-feedback', 'customer-language', 'reports']) {
    assert.ok(keys.includes(k), `missing default folder ${k}`);
  }
  assert.equal(kindOfPath('brain/pain-points/crm-hygiene.md'), 'pain_point');
  assert.equal(kindOfPath('brain/product-feedback/slack-alerts.md'), 'product_feedback');
  assert.equal(kindOfPath('brain/customer-language/buyer-phrases.md'), 'customer_language');
  assert.equal(kindOfPath('brain/reports/2026-12-15-intelligence-report.md'), 'report');
});

test('painPointProposals groups recurring pains across independent accounts', () => {
  const facts = [
    { id: '1', entity_id: 'e1', category: 'pain', label: 'CRM data quality blocks AI adoption', text: 'CRM data quality blocks AI adoption', quote: 'Our CRM is too messy for AI tools to trust', speaker: 'Dom', source_ref: 'source://wispr/1', said_at: '2026-12-10T00:00:00Z', metadata: {} },
    { id: '2', entity_id: 'e2', category: 'pain', label: 'CRM data quality blocks AI adoption', text: 'Messy CRM data stops AI adoption', quote: 'We tried AI on HubSpot but the data is garbage', speaker: 'Aron', source_ref: 'source://wispr/2', said_at: '2026-12-12T00:00:00Z', metadata: {} },
    { id: '3', entity_id: 'e3', category: 'pain', label: 'One-off unique issue', text: 'One-off unique issue', source_ref: 'source://wispr/3', said_at: '2026-12-12T00:00:00Z', metadata: {} },
  ];
  const accountOf = (f) => ({ e1: 'Harborline', e2: 'Fernpoint', e3: 'Bramwell' }[f.entity_id]);
  const out = painPointProposals({ facts, items: [], accountOf });
  assert.equal(out.length, 1);
  assert.equal(out[0].section, 'pain-points');
  assert.equal(out[0].fields.accounts, 2);
  assert.equal(out[0].fields.mentions, 2);
});

test('productFeedbackProposals captures feature requests and customer-frame feedback', () => {
  const facts = [
    { id: '1', entity_id: 'e1', category: 'product_feedback', label: 'Need Slack alerts for deal risks', text: 'Would love Slack alerts for deal risks', quote: 'Would love Slack alerts when a deal goes quiet', speaker: 'Ka', source_ref: 'source://wispr/1', said_at: '2026-12-11T00:00:00Z', metadata: {} },
  ];
  const out = productFeedbackProposals({ facts, items: [], accountOf: () => 'Lumen' });
  assert.equal(out.length, 1);
  assert.equal(out[0].section, 'product-feedback');
  assert.equal(out[0].fields.accounts, 1);
});

test('customerLanguageProposals collects deduplicated verbatim buyer quotes', () => {
  const facts = [
    { id: '1', entity_id: 'e1', category: 'pain', text: 'Messy CRM', quote: 'We cannot justify a full-time RevOps hire at this stage', speaker: 'Dom', source_ref: 'source://wispr/1', said_at: '2026-12-10T00:00:00Z', metadata: {} },
    { id: '2', entity_id: 'e2', category: 'objection', text: 'Privacy', quote: 'We need self-hosting before we connect our executive inbox', speaker: 'Ka', source_ref: 'source://wispr/2', said_at: '2026-12-12T00:00:00Z', metadata: {} },
  ];
  const out = customerLanguageProposals({ facts, items: [], accountOf: (f) => (f.entity_id === 'e1' ? 'Harborline' : 'Lumen') });
  assert.equal(out.length, 1);
  assert.equal(out[0].section, 'customer-language');
  assert.equal(out[0].fields.phrases.length, 2);
});

test('mergeSemanticGroups clusters zero-overlap synonym pain points in the same batch into one canonical file', async () => {
  const raw = [
    {
      title: 'CRM data is messy',
      facts: [{ id: '1', entity_id: 'e1', category: 'pain', text: 'CRM data is messy', quote: 'Our CRM is a total mess', speaker: 'Dom', source_ref: 'source://wispr/1', said_at: '2026-12-10T00:00:00Z', metadata: {} }],
      accounts: new Set(['Harborline']), refs: new Set(['source://wispr/1']), phrasings: new Set(),
    },
    {
      title: 'HubSpot fields go stale',
      facts: [{ id: '2', entity_id: 'e2', category: 'pain', text: 'HubSpot fields go stale', quote: 'Reps never update HubSpot fields', speaker: 'Aron', source_ref: 'source://wispr/2', said_at: '2026-12-12T00:00:00Z', metadata: {} }],
      accounts: new Set(['Fernpoint']), refs: new Set(['source://wispr/2']), phrasings: new Set(),
    },
  ];
  const fakeMatcher = async (cand, entries) => {
    if (cand.title === 'HubSpot fields go stale' && entries.some(e => e.title === 'CRM data is messy')) {
      return { entry: entries.find(e => e.title === 'CRM data is messy') };
    }
    return null;
  };
  const { groups, matchMap } = await mergeSemanticGroups(raw, {
    folder: 'pain-points', existingItems: [], existingEntries: [], judge: async () => true, matcher: fakeMatcher,
  });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].accounts.size, 2);
  assert.ok(groups[0].phrasings.has('HubSpot fields go stale'));
  const proposals = painPointProposals({ groups, items: [], accountOf: (f) => (f.entity_id === 'e1' ? 'Harborline' : 'Fernpoint'), matchOf: (t) => matchMap.get(t) ?? null });
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].title, 'CRM data is messy');
  assert.equal(proposals[0].fields.accounts, 2);
  assert.equal(proposals[0].fields.mentions, 2);
});

test('mergeSemanticGroups merges differently-worded feedback into an existing Brain file without duplicating', async () => {
  const existingItem = { id: 'fb1', key: 'slack-deal-notifications', title: 'Slack deal notifications', path: 'brain/product-feedback/slack-deal-notifications.md', status: 'live', fields: { mentions: 1 } };
  const existingEntries = [{ path: existingItem.path, title: existingItem.title }];
  const raw = [
    {
      title: 'Ping reps when accounts go quiet',
      facts: [{ id: '9', entity_id: 'e9', category: 'product_feedback', text: 'Ping reps when accounts go quiet', quote: 'Alert us in Slack when a deal goes silent', speaker: 'Ka', source_ref: 'source://wispr/9', said_at: '2026-12-14T00:00:00Z', metadata: {} }],
      accounts: new Set(['Lumen']), refs: new Set(['source://wispr/9']), phrasings: new Set(['Alert us in Slack when a deal goes silent']),
    },
  ];
  const fakeMatcher = async (_cand, entries) => ({ entry: entries[0] });
  const { groups, matchMap } = await mergeSemanticGroups(raw, {
    folder: 'product-feedback', existingItems: [existingItem], existingEntries, judge: async () => true, matcher: fakeMatcher,
  });
  const proposals = productFeedbackProposals({ groups, items: [existingItem], accountOf: () => 'Lumen', matchOf: (t) => matchMap.get(t) ?? null });
  assert.equal(proposals.length, 1);
  assert.equal(proposals[0].item_id, 'fb1');
  assert.equal(proposals[0].path, existingItem.path);
  assert.equal(proposals[0].title, 'Slack deal notifications');
});
