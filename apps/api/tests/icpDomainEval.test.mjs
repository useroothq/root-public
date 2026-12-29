// ICP and targeting domain five-question end-to-end eval suite.
//
// Proves the ICP vertical slice (GET-1921 domain + GET-1922 ICP method nodes +
// GET-1923 domain memory + build-icp & classify-and-score-accounts skill wiring +
// audit area=icp / winRateDecided / wonRevenueShare code paths) over Harborline.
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
  winRateDecided,
  wonRevenueShare,
} from '@useroothq/core';

const NOW = Date.parse('2026-12-16T12:00:00Z');

const ICP_DOMAIN_STORE = {
  'brain/domains/icp/state.md': {
    path: 'brain/domains/icp/state.md',
    body: '# ICP and targeting: Where we stand\n\nIn-ICP win rate 60.0% vs 25.0% outside ICP (ICP-03 green); 12% of Q4 wins outside ICP.',
    version: 1,
    updated_at: '2026-12-15T10:00:00Z',
  },
};

test('Q1: "Is our written ICP backed by closed deals?" -> icp-definition node + audit area=icp + winRateDecided', async () => {
  const node = readNodeView('icp/icp-definition');
  assert.equal(node.status, 200);
  assert.deepEqual(node.body.node.checks, ['ICP-01', 'ICP-03']);

  const r = await readReport('audit', { area: 'icp' }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      audit: async (_sb, _ws, { area }) => ({
        area,
        checks: [
          { id: 'ICP-01', status: 'green', passed: true },
          { id: 'ICP-03', status: 'green', in_icp_win_rate_pct: 60, out_icp_win_rate_pct: 25 },
        ],
      }),
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.params.area, 'icp');
  assert.equal(winRateDecided({ won: 12, lost: 8, no_decision: 4 }).value_pct, 60);
});

test('Q2: "Is our buyer base drifting away from our written ICP?" -> icp-drift node covers ICP-02/06/07 and wonRevenueShare', () => {
  const node = readNodeView('icp/icp-drift');
  assert.equal(node.status, 200);
  assert.deepEqual(node.body.node.checks, ['ICP-02', 'ICP-06', 'ICP-07']);
  assert.equal(wonRevenueShare({ part_usd: 120000, total_usd: 1000000 }).value_pct, 12);
});

test('Q3: "Which accounts fit our ICP and which tier should we work first?" -> account-scoring node enforces unknown is never zero', () => {
  const node = readNodeView('icp/account-scoring');
  assert.equal(node.status, 200);
  assert.deepEqual(node.body.node.checks, ['ICP-05', 'ICP-06']);
  assert.match(node.body.node.body, /Unknown data is never zero/);
});

test('Q4: "Which companies should we disqualify early and what buying signals matter?" -> bad-fit & buying-signals nodes valid', () => {
  const badFit = readNodeView('icp/bad-fit-disqualification');
  const signals = readNodeView('icp/buying-signals');
  assert.equal(badFit.status, 200);
  assert.equal(signals.status, 200);
  assert.ok(badFit.body.node.checks.includes('ICP-04'));
  assert.ok(signals.body.node.metrics.includes('signals_raised'));
});

test('Q5: "What is our ICP domain memory and method coverage?" -> 5 valid nodes, buyers fed_by rule, ICP skills wired', async () => {
  const allNodes = loadKnowledgeNodes();
  const allIds = allNodes.map(n => n.id);
  const icpNodes = listDomainNodes('icp');
  assert.deepEqual(icpNodes.map(n => n.id), [
    'icp/account-scoring',
    'icp/bad-fit-disqualification',
    'icp/buying-signals',
    'icp/icp-definition',
    'icp/icp-drift',
  ]);
  for (const n of allNodes.filter(x => x.domain === 'icp')) {
    assert.deepEqual(validateNode(n, { allNodeIds: allIds }), []);
  }

  const r = await readDomainView({}, 'ws', 'icp', {
    read: (db, ws, id) => gtmBrain.readDomainMemory(db, ws, id, { loadFile: async (p) => ICP_DOMAIN_STORE[p] ?? null }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.domain.id, 'icp');
  assert.equal(r.body.domain.fed_by, 'buyers');
  assert.equal(r.body.nodes.length, 5);
  assert.match(r.body.memory.hearing.template, /buyer evidence/);

  const reviewSkill = readFileSync(fileURLToPath(new URL('../src/systemSkills/build-icp/SKILL.md', import.meta.url)), 'utf8');
  const scoreSkill = readFileSync(fileURLToPath(new URL('../src/systemSkills/classify-and-score-accounts/SKILL.md', import.meta.url)), 'utf8');
  assert.match(reviewSkill, /brain \{ action: "domain", domain: "icp" \}/);
  assert.match(reviewSkill, /brain \{ action: "node", id: "icp\/icp-definition" \}/);
  assert.match(scoreSkill, /brain \{ action: "domain", domain: "icp" \}/);
  assert.match(scoreSkill, /brain \{ action: "node", id: "icp\/account-scoring" \}/);
});
