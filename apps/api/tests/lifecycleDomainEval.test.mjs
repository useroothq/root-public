// Customer lifecycle domain five-question end-to-end eval suite.
//
// Proves the Customer lifecycle vertical slice (GET-1921 domain + GET-1922 lifecycle method
// nodes + GET-1923 domain memory + customer_success / audit area=renewals / customerRetention
// code paths) over Harborline.
import test from 'node:test';
import assert from 'node:assert/strict';

import { readReport } from '../src/routes/v2/report.mjs';
import { readDomainView, readNodeView } from '../src/routes/v2/gtmBrain.mjs';
import {
  gtmBrain,
  listDomainNodes,
  validateNode,
  loadKnowledgeNodes,
  customerRetention,
} from '@useroothq/core';

const NOW = Date.parse('2026-12-16T12:00:00Z');

const LIFECYCLE_DOMAIN_STORE = {
  'brain/domains/lifecycle/state.md': {
    path: 'brain/domains/lifecycle/state.md',
    body: '# Customer lifecycle: Where we stand\n\n90.0% customer retention; 2 accounts at risk, 3 expansion asks without open deals.',
    version: 1,
    updated_at: '2026-12-15T16:00:00Z',
  },
};

test('Q1: "Which customers are healthy and which are at risk?" -> customer-health node + customer_success report', async () => {
  const node = readNodeView('lifecycle/customer-health');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.metrics.includes('customer_retention'));

  const r = await readReport('customer_success', { limit: 10 }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      customer_success: async (_sb, _ws, { limit }) => ({
        limit,
        at_risk: [{ account: 'Fernpoint', driver: 'Champion left (call, 4 Dec)' }],
        expansion: [{ account: 'Lumen', signal: 'Asked about 50 more seats (call, 8 Dec)' }],
      }),
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.params.limit, 10);
  assert.equal(r.body.at_risk.length, 1);
});

test('Q2: "Are upcoming renewals separated from new business?" -> renewal-readiness node + audit area=renewals (PIPE-05)', async () => {
  const node = readNodeView('lifecycle/renewal-readiness');
  assert.equal(node.status, 200);
  assert.deepEqual(node.body.node.checks, ['PIPE-05', 'PIPE-02']);

  const r = await readReport('audit', { area: 'renewals' }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      audit: async (_sb, _ws, { area }) => ({
        area,
        checks: [{ id: 'PIPE-05', status: 'red', affected: 3, eligible: 40 }],
      }),
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.params.area, 'renewals');
  assert.equal(r.body.checks[0].id, 'PIPE-05');
});

test('Q3: "Which customers are asking for expansion with no open deal?" -> expansion-signals & sales-to-cs-handoff nodes', () => {
  const exp = readNodeView('lifecycle/expansion-signals');
  const handoff = readNodeView('lifecycle/sales-to-cs-handoff');
  assert.equal(exp.status, 200);
  assert.equal(handoff.status, 200);
  assert.ok(exp.body.node.checks.includes('PIPE-05'));
  assert.ok(handoff.body.node.checks.includes('ACT-01'));
});

test('Q4: "What is our customer retention rate?" -> churn-and-retention node + customerRetention in registry', () => {
  const node = readNodeView('lifecycle/churn-and-retention');
  assert.equal(node.status, 200);
  assert.deepEqual(node.body.node.checks, ['ICP-04']);

  const ret = customerRetention({ customers: 20, churned: 2 });
  assert.equal(ret.value_pct, 90);
});

test('Q5: "What is our Customer lifecycle domain memory and method coverage?" -> 5 valid nodes, both fed_by rule', async () => {
  const allNodes = loadKnowledgeNodes();
  const allIds = allNodes.map(n => n.id);
  const lcNodes = listDomainNodes('lifecycle');
  assert.deepEqual(lcNodes.map(n => n.id), [
    'lifecycle/churn-and-retention',
    'lifecycle/customer-health',
    'lifecycle/expansion-signals',
    'lifecycle/renewal-readiness',
    'lifecycle/sales-to-cs-handoff',
  ]);
  for (const n of allNodes.filter(x => x.domain === 'lifecycle')) {
    assert.deepEqual(validateNode(n, { allNodeIds: allIds }), []);
  }

  const r = await readDomainView({}, 'ws', 'lifecycle', {
    read: (db, ws, id) => gtmBrain.readDomainMemory(db, ws, id, { loadFile: async (p) => LIFECYCLE_DOMAIN_STORE[p] ?? null }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.domain.id, 'lifecycle');
  assert.equal(r.body.domain.fed_by, 'both');
  assert.equal(r.body.nodes.length, 5);
  assert.match(r.body.text, /90\.0% customer retention/);
  assert.match(r.body.memory.hearing.template, /both own-company and buyer evidence/);
});
