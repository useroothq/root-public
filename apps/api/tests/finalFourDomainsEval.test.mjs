// Final four RevOps domains end-to-end eval suite:
//   - metrics (Definitions, metrics and benchmarks)
//   - capacity (Territory, quota and capacity)
//   - ownership (Ownership, routing and handoffs)
//   - operating-model (RevOps operating model)
//
// Completes 10/10 RevOps domain vertical slices over Harborline.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { readReport } from '../src/routes/v2/report.mjs';
import { readDefinitions } from '../src/routes/v2/metrics.mjs';
import { readDomainView, readNodeView } from '../src/routes/v2/gtmBrain.mjs';
import {
  gtmBrain,
  REVOPS_DOMAIN_IDS,
  listDomainNodes,
  validateNode,
  loadKnowledgeNodes,
  capacityFromText,
  targetsFromText,
  winRate,
  winRateDecided,
  metricSettings,
} from '@useroothq/core';

const NOW = Date.parse('2026-12-17T12:00:00Z');

test('Metrics domain: shared definitions, no-decision policy, sales velocity and own-history thresholds', async () => {
  for (const id of [
    'metrics/shared-definitions',
    'metrics/no-decision-policy',
    'metrics/sales-velocity',
    'metrics/benchmarks-vs-own-history',
  ]) {
    assert.equal(readNodeView(id).status, 200, `missing node ${id}`);
  }

  const db = {
    from: () => ({
      select: () => ({ eq: () => ({ eq: () => ({ limit: () => ({ maybeSingle: async () => ({ data: null }) }) }) }) }),
    }),
  };
  const defs = await readDefinitions(db, 'ws', { load: async () => metricSettings({ no_decision_counts_as_loss: true }) });
  assert.equal(defs.settings.no_decision_counts_as_loss, true);
  assert.ok(defs.metrics.some(m => m.key === 'win_rate'));
  assert.ok(defs.metrics.some(m => m.key === 'sales_capacity'));

  const counts = { won: 8, lost: 12, no_decision: 5 };
  assert.equal(winRate(counts, metricSettings({ no_decision_counts_as_loss: true })).value_pct, 32);
  assert.equal(winRateDecided(counts).value_pct, 40);

  const dom = await readDomainView({}, 'ws', 'metrics', {
    read: (d, ws, id) => gtmBrain.readDomainMemory(d, ws, id, { loadFile: async () => null }),
  });
  assert.equal(dom.status, 200);
  assert.equal(dom.body.domain.fed_by, 'own_company');
  assert.equal(dom.body.nodes.length, 4);
});

test('Capacity domain: quota/ramp model, hiring lead time, territory balance and buffer against target', async () => {
  for (const id of [
    'capacity/quota-and-ramp-model',
    'capacity/hiring-lead-time',
    'capacity/territory-balance',
    'capacity/quota-to-target-buffer',
  ]) {
    assert.equal(readNodeView(id).status, 200, `missing node ${id}`);
  }

  const capacityMd = [
    '| Rep | Role | Start | End | Ramp (months) | Quarterly quota | Confirmed |',
    '| --- | --- | --- | --- | --- | --- | --- |',
    '| Dana Whitlow | AE | 2026-01-01 | - | 3 | $200,000 | 2026-12-10 |',
    '| Samira Patel | AE | 2026-01-01 | - | 3 | $200,000 | 2026-12-10 |',
    '| Planned AE #1 | AE | 2027-01-01 | - | 3 | $160,000 | 2026-12-10 |',
  ].join('\n');
  const targetsMd = '| Period | New business target | Confirmed |\n| --- | --- | --- |\n| 2027-Q1 | $400,000 | 2026-12-10 |';

  const r = await readReport('capacity', { period: 'next_quarter' }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      capacity: async () => capacityFromText(capacityMd),
      targets: async () => targetsFromText(targetsMd),
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.ramped_fte, 2.5);
  assert.equal(r.body.sales_capacity_usd, 480000);
  assert.equal(r.body.capacity_coverage_pct, 120);
  assert.equal(r.body.capacity_surplus_usd, 80000);
});

test('Ownership domain: account ownership, lead routing SLA, rules of engagement and handoff discipline', async () => {
  for (const id of [
    'ownership/account-ownership',
    'ownership/lead-routing-and-sla',
    'ownership/rules-of-engagement',
    'ownership/handoff-discipline',
  ]) {
    assert.equal(readNodeView(id).status, 200, `missing node ${id}`);
  }

  const dom = await readDomainView({}, 'ws', 'ownership', {
    read: (d, ws, id) => gtmBrain.readDomainMemory(d, ws, id, { loadFile: async () => null }),
  });
  assert.equal(dom.status, 200);
  assert.equal(dom.body.domain.fed_by, 'own_company');
  assert.equal(dom.body.nodes.length, 4);
  assert.match(dom.body.memory.hearing.template, /own-company only/);
});

test('Operating model domain: GTM audit/roadmap, cadence, AI governance, decision loop and gtm-audit skill wiring', async () => {
  for (const id of [
    'operating-model/gtm-audit-and-roadmap',
    'operating-model/revops-cadence',
    'operating-model/ai-and-agent-governance',
    'operating-model/decision-memory-loop',
  ]) {
    assert.equal(readNodeView(id).status, 200, `missing node ${id}`);
  }

  const skillText = readFileSync(fileURLToPath(new URL('../src/systemSkills/gtm-audit/SKILL.md', import.meta.url)), 'utf8');
  assert.match(skillText, /brain \{ action: "domain", domain: "operating-model" \}/);
  assert.match(skillText, /brain \{ action: "node", id: "operating-model\/gtm-audit-and-roadmap" \}/);
  assert.match(skillText, /brain\/domains\/operating-model\/state\.md/);
});

test('All 10 RevOps domains have validated method nodes and one-read domain memory', async () => {
  const allNodes = loadKnowledgeNodes();
  const allIds = allNodes.map(n => n.id);
  assert.equal(REVOPS_DOMAIN_IDS.length, 10);
  for (const domainId of REVOPS_DOMAIN_IDS) {
    const domNodes = listDomainNodes(domainId);
    assert.ok(domNodes.length >= 4, `domain ${domainId} should have >= 4 nodes`);
    const r = await readDomainView({}, 'ws', domainId, {
      read: (d, ws, id) => gtmBrain.readDomainMemory(d, ws, id, { loadFile: async () => null }),
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.nodes.length, domNodes.length);
  }
  for (const node of allNodes) {
    assert.deepEqual(validateNode(node, { allNodeIds: allIds }), [], `node ${node.id} invalid`);
  }
});
