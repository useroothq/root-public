// Data and CRM foundation domain five-question end-to-end eval suite.
//
// Proves the Data and CRM foundation vertical slice (GET-1921 domain + GET-1922 crm-data method
// nodes + GET-1923 domain memory + keep-the-crm-clean skill wiring + audit / crm_coverage /
// closeDateMoves code paths) over Harborline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { readReport } from '../src/routes/v2/report.mjs';
import { readDomainView, readNodeView } from '../src/routes/v2/gtmBrain.mjs';
import {
  gtmBrain,
  listDomainNodes,
  validateNode,
  loadKnowledgeNodes,
  closeDateMoves,
  quietDeals,
  metricSettings,
} from '@useroothq/core';

const NOW = Date.parse('2026-12-16T12:00:00Z');

const CRM_DATA_DOMAIN_STORE = {
  'brain/domains/crm-data/state.md': {
    path: 'brain/domains/crm-data/state.md',
    body: '# Data and CRM foundation: Where we stand\n\nDQ-01: 2 unowned open deals. DQ-03: 4 duplicate company domains.',
    version: 1,
    updated_at: '2026-12-15T11:00:00Z',
  },
  'brain/domains/crm-data/decisions.md': {
    path: 'brain/domains/crm-data/decisions.md',
    body: '| Date | Decision | Confirmed by | Why | Check back |\n| --- | --- | --- | --- | --- |\n| 2026-12-15 | Never auto-merge companies on name alone | Dana Whitlow | Prevents collapsing subsidiaries | 2027-01-15 |',
    version: 1,
    updated_at: '2026-12-15T11:05:00Z',
  },
};

test('Q1: "Can we trust our CRM core fields and owners?" -> crm-data-quality node + data_hygiene audit report', async () => {
  const node = readNodeView('crm-data/crm-data-quality');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.checks.includes('DQ-01'));
  assert.ok(node.body.node.checks.includes('DQ-02'));

  const r = await readReport('audit', { area: 'data_hygiene' }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      audit: async (_sb, _ws, { area }) => ({
        area,
        checks: [
          { id: 'DQ-01', status: 'red', affected: 2, eligible: 20 },
          { id: 'DQ-03', status: 'yellow', affected: 4, eligible: 100 },
        ],
      }),
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.params.area, 'data_hygiene');
  assert.equal(r.body.checks[0].id, 'DQ-01');
});

test('Q2: "Which companies are duplicates splitting history?" -> duplicate-accounts node checks DQ-03/DQ-04 and forbids name-only auto-merge', () => {
  const node = readNodeView('crm-data/duplicate-accounts');
  assert.equal(node.status, 200);
  assert.deepEqual(node.body.node.checks, ['DQ-03', 'DQ-04']);
  assert.match(node.body.node.body, /Never auto-merge companies on name alone/);
});

test('Q3: "What buyer conversations and commitments never reached the CRM?" -> activity-capture node + crm_coverage report', async () => {
  const node = readNodeView('crm-data/activity-capture');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.checks.includes('ACT-01'));

  const r = await readReport('crm_coverage', { since_days: 30 }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      crm_coverage: async (_sb, _ws, { sinceDays }) => ({
        since_days: sinceDays,
        unlogged_conversations: 14,
        open_commitments: 5,
        unanswered_questions: 3,
      }),
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.params.since_days, 30);
  assert.equal(r.body.unlogged_conversations, 14);
});

test('Q4: "How do we clean stale fields without guessing?" -> evidence-backed-cleanup & boundary nodes + quiet/slippage metrics', () => {
  const cleanup = readNodeView('crm-data/evidence-backed-cleanup');
  const boundary = readNodeView('crm-data/crm-as-system-of-record');
  assert.equal(cleanup.status, 200);
  assert.equal(boundary.status, 200);
  assert.match(cleanup.body.node.body, /no quote, no fix/i);
  assert.match(boundary.body.node.body, /deals are born in the CRM/);

  assert.equal(closeDateMoves([
    { close_date: '2026-11-30', changed_at: '2026-10-10T00:00:00Z' },
    { close_date: '2026-12-31', changed_at: '2026-11-10T00:00:00Z' },
  ]).moves, 1);
  assert.equal(quietDeals([{ id: 'd1', last_activity_at: '2026-11-01T00:00:00Z', opened_at: '2026-10-01T00:00:00Z' }], metricSettings(), NOW).count, 1);
});

test('Q5: "What is our Data & CRM domain memory and method coverage?" -> 5 valid nodes, own_company fed_by rule, keep-the-crm-clean wired', async () => {
  const allNodes = loadKnowledgeNodes();
  const allIds = allNodes.map(n => n.id);
  const crmNodes = listDomainNodes('crm-data');
  assert.deepEqual(crmNodes.map(n => n.id), [
    'crm-data/activity-capture',
    'crm-data/crm-as-system-of-record',
    'crm-data/crm-data-quality',
    'crm-data/duplicate-accounts',
    'crm-data/evidence-backed-cleanup',
  ]);
  for (const n of allNodes.filter(x => x.domain === 'crm-data')) {
    assert.deepEqual(validateNode(n, { allNodeIds: allIds }), []);
  }

  const r = await readDomainView({}, 'ws', 'crm-data', {
    read: (db, ws, id) => gtmBrain.readDomainMemory(db, ws, id, { loadFile: async (p) => CRM_DATA_DOMAIN_STORE[p] ?? null }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.domain.id, 'crm-data');
  assert.equal(r.body.domain.fed_by, 'own_company');
  assert.equal(r.body.summary.populated_slots, 2);
  assert.equal(r.body.nodes.length, 5);
  assert.match(r.body.memory.hearing.template, /own-company only/);

  const skillText = readFileSync(fileURLToPath(new URL('../src/systemSkills/keep-the-crm-clean/SKILL.md', import.meta.url)), 'utf8');
  assert.match(skillText, /brain \{ action: "domain", domain: "crm-data" \}/);
  assert.match(skillText, /brain \{ action: "node", id: "crm-data\/evidence-backed-cleanup" \}/);
  assert.match(skillText, /brain\/domains\/crm-data\/state\.md/);
});
