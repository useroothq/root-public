// Win/loss and learning domain five-question end-to-end eval suite.
//
// Proves the Win/loss vertical slice (GET-1921 domain + GET-1922 Win/loss method nodes +
// GET-1923 domain memory + win-loss & objections skill wiring + win_loss / complaints /
// winRate / avgDealSize / wonRevenueShare code paths) over Harborline.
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
  avgDealSize,
  wonRevenueShare,
  winRate,
  metricSettings,
} from '@useroothq/core';

const NOW = Date.parse('2026-12-16T12:00:00Z');

const WIN_LOSS_DOMAIN_STORE = {
  'brain/domains/win-loss/state.md': {
    path: 'brain/domains/win-loss/state.md',
    body: '# Win/loss and learning: Where we stand\n\nLast 6 months: 33.3% win rate; top primary loss reason is no decision (9), followed by Halvara (4).',
    version: 1,
    updated_at: '2026-12-15T12:00:00Z',
  },
};

test('Q1: "Why are we losing deals?" -> primary_loss_reasons node + win_loss report returns mutually exclusive reasons', async () => {
  const node = readNodeView('win-loss/primary-loss-reasons');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.metrics.includes('primary_loss_reasons'));

  const r = await readReport('win_loss', { months: 12 }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      win_loss: async () => ({
        supports: { headline: true },
        headline: { won: 10, lost: 15, no_decision: 5 },
        primary_reasons: {
          reasons: [{ reason: 'no_decision', count: 9 }, { reason: 'competitor', count: 6 }, { reason: 'budget', count: 5 }],
          split: [{ label: 'no_decision', count: 9 }, { label: 'Halvara', count: 4 }, { label: 'Quillbridge', count: 2 }, { label: 'budget', count: 5 }],
        },
      }),
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.params.months, 12);
  assert.equal(r.body.primary_reasons.split[0].label, 'no_decision');
  assert.equal(r.body.primary_reasons.split.reduce((s, x) => s + x.count, 0), 20);
});

test('Q2: "Who are we really losing to vs only mentioned?" -> competitor-losses node distinguishes primary losses from mentions', () => {
  const node = readNodeView('win-loss/competitor-losses');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.metrics.includes('losses_by_competitor'));
  assert.match(node.body.node.body, /primary loss reasons/);
});

test('Q3: "Where do our best customers come from?" -> wins-by-source node + avgDealSize & wonRevenueShare in registry', () => {
  const node = readNodeView('win-loss/wins-by-source');
  assert.equal(node.status, 200);
  assert.ok(node.body.node.metrics.includes('wins_by_source'));

  const avg = avgDealSize([
    { outcome: 'won', value_usd: 60000 },
    { outcome: 'won', value_usd: 90000 },
    { outcome: 'won', value_usd: null },
  ]);
  assert.equal(avg.value_usd, 75000);
  assert.equal(avg.deals_with_value, 2);

  const share = wonRevenueShare({ part_usd: 150000, total_usd: 300000 });
  assert.equal(share.value_pct, 50);

  const wr = winRate({ won: 10, lost: 15, no_decision: 5 }, metricSettings({ no_decision_counts_as_loss: true }));
  assert.equal(wr.value_pct, 33.3);
});

test('Q4: "What do existing customers complain about most?" -> customer-complaints node + complaints report ranks distinct accounts', async () => {
  assert.equal(readNodeView('win-loss/buyer-objections').status, 200);
  assert.equal(readNodeView('win-loss/customer-complaints').status, 200);

  const r = await readReport('complaints', { since: 'quarter' }, {
    supabase: {}, workspaceId: 'ws', now: NOW,
    builders: {
      complaints: async () => ({
        themes: [
          { theme: 'Slow CRM sync', accounts: 6, previous_accounts: 2 },
          { theme: 'Missing SSO', accounts: 3, previous_accounts: 3 },
        ],
      }),
    },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.params.since, 'quarter');
  assert.equal(r.body.themes[0].accounts, 6);
});

test('Q5: "What is our Win/loss domain memory and method coverage?" -> 5 valid nodes, buyer fed_by rule, skills wired', async () => {
  const allNodes = loadKnowledgeNodes();
  const allIds = allNodes.map(n => n.id);
  const wlNodes = listDomainNodes('win-loss');
  assert.deepEqual(wlNodes.map(n => n.id), [
    'win-loss/buyer-objections',
    'win-loss/competitor-losses',
    'win-loss/customer-complaints',
    'win-loss/primary-loss-reasons',
    'win-loss/wins-by-source',
  ]);
  for (const n of allNodes.filter(x => x.domain === 'win-loss')) {
    assert.deepEqual(validateNode(n, { allNodeIds: allIds }), []);
  }

  const r = await readDomainView({}, 'ws', 'win-loss', {
    read: (db, ws, id) => gtmBrain.readDomainMemory(db, ws, id, { loadFile: async (p) => WIN_LOSS_DOMAIN_STORE[p] ?? null }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.domain.id, 'win-loss');
  assert.equal(r.body.domain.fed_by, 'buyers');
  assert.equal(r.body.nodes.length, 5);
  assert.match(r.body.memory.hearing.template, /buyer evidence/);

  const wlSkill = readFileSync(fileURLToPath(new URL('../src/systemSkills/win-loss/SKILL.md', import.meta.url)), 'utf8');
  const objSkill = readFileSync(fileURLToPath(new URL('../src/systemSkills/objections/SKILL.md', import.meta.url)), 'utf8');
  assert.match(wlSkill, /brain \{ action: "domain", domain: "win-loss" \}/);
  assert.match(wlSkill, /brain \{ action: "node", id: "win-loss\/primary-loss-reasons" \}/);
  assert.match(objSkill, /brain \{ action: "domain", domain: "win-loss" \}/);
  assert.match(objSkill, /brain \{ action: "node", id: "win-loss\/buyer-objections" \}/);
});
