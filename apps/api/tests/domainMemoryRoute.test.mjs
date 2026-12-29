// GET-1923: GET /v2/gtm-brain/domain/:id one-read-per-domain and pipeline-review skill wiring.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { readDomainView, readNodeView } from '../src/routes/v2/gtmBrain.mjs';
import { gtmBrain, REVOPS_DOMAIN_IDS, loadKnowledgeNodes } from '@useroothq/core';
import { RULES } from '../src/lib/gtmAudit/rules.mjs';

test('readDomainView returns 200 with all three memory slots for a valid domain', async () => {
  const store = {
    'brain/domains/pipeline/state.md': {
      path: 'brain/domains/pipeline/state.md',
      body: '# Pipeline and deals: Where we stand\n\nBaseline recorded.',
      version: 1,
      updated_at: '2026-12-16T09:00:00Z',
    },
  };
  const r = await readDomainView({}, 'ws', 'pipeline', {
    read: (db, ws, id) => gtmBrain.readDomainMemory(db, ws, id, { loadFile: async (p) => store[p] ?? null }),
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.domain.id, 'pipeline');
  assert.equal(r.body.summary.populated_slots, 1);
  assert.equal(r.body.memory.state.exists, true);
  assert.equal(r.body.memory.decisions.exists, false);
  assert.equal(r.body.memory.hearing.exists, false);
  assert.match(r.body.text, /Baseline recorded\./);
});

test('readDomainView returns 400 with the valid domain list for an unknown domain', async () => {
  const r = await readDomainView({}, 'ws', 'not-a-domain');
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'unknown_domain');
  assert.deepEqual(r.body.valid, [...REVOPS_DOMAIN_IDS]);
});

test('pipeline-review skill reads and writes back to Pipeline domain memory', () => {
  const skillPath = fileURLToPath(new URL('../src/systemSkills/pipeline-review/SKILL.md', import.meta.url));
  const text = readFileSync(skillPath, 'utf8');
  assert.match(text, /brain \{ action: "domain", domain: "pipeline" \}/);
  assert.match(text, /brain \{ action: "node", id: "pipeline\/pipeline-coverage" \}/);
  assert.match(text, /brain\/domains\/pipeline\/state\.md/);
  assert.match(text, /brain\/domains\/pipeline\/decisions\.md/);
  assert.match(text, /brain\/domains\/pipeline\/hearing\.md/);
});

test('readNodeView returns 200 for a Pipeline node, 404 for unknown, 400 when missing id', () => {
  const ok = readNodeView('pipeline/pipeline-coverage');
  assert.equal(ok.status, 200);
  assert.equal(ok.body.node.id, 'pipeline/pipeline-coverage');
  assert.equal(readNodeView('pipeline/nope').status, 404);
  assert.equal(readNodeView('').status, 400);
});

test('every audit check ID referenced in any method node exists in gtmAudit/rules.mjs', () => {
  const validRuleIds = new Set(RULES.map(r => r.id));
  const nodes = loadKnowledgeNodes();
  assert.ok(nodes.length >= 22);
  for (const node of nodes) {
    for (const checkId of node.checks ?? []) {
      assert.ok(validRuleIds.has(checkId), `node ${node.id} references unknown audit check "${checkId}"`);
    }
  }
});

test('GTM audit results and scorecard rows carry their RevOps domain via AUDIT_AREA_DOMAINS', async () => {
  const { runChecks, runCounts, scorecard } = await import('../src/lib/gtmAudit/rules.mjs');
  const { domainForAuditArea, REVOPS_DOMAIN_IDS } = await import('@useroothq/core');

  const snap = {
    source: 'warehouse',
    as_of: '2026-12-18T00:00:00Z',
    deals: [{ id: 'd1', name: 'Harborline', stage: 'proposal', amount: 50000, close_date: '2026-12-01', opened_at: '2026-11-01', owner_id: 'u1', account_id: 'a1' }],
    accounts: [{ id: 'a1', name: 'Harborline', domain: 'harborline.example', owner_id: 'u1' }],
    stage_history: [],
  };
  const results = runChecks(snap, { now: Date.parse('2026-12-18T00:00:00Z') });
  assert.ok(results.length > 0);
  for (const r of results) {
    assert.equal(r.domain, domainForAuditArea(r.area), `rule ${r.id} (${r.area}) carries its RevOps domain`);
    assert.ok(REVOPS_DOMAIN_IDS.includes(r.domain));
  }

  const sc = scorecard(results);
  for (const row of sc) {
    assert.equal(row.domain, domainForAuditArea(row.area), `scorecard area ${row.area} carries its RevOps domain`);
    assert.ok(REVOPS_DOMAIN_IDS.includes(row.domain));
  }

  const countResults = runCounts({ mode: 'counts', checks: { 'PIPE-02': { eligible: 10, affected: 2 } } });
  for (const r of countResults) {
    assert.equal(r.domain, domainForAuditArea(r.area));
  }
});

test('all 10 RevOps domains have a system skill closing the domain memory write-back loop', async () => {
  const { readdirSync, readFileSync, existsSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const { REVOPS_DOMAIN_IDS } = await import('@useroothq/core');

  const dir = fileURLToPath(new URL('../src/systemSkills/', import.meta.url));
  const allSkillText = readdirSync(dir)
    .map(slug => join(dir, slug, 'SKILL.md'))
    .filter(p => existsSync(p))
    .map(p => readFileSync(p, 'utf8'))
    .join('\n');

  for (const id of REVOPS_DOMAIN_IDS) {
    assert.ok(
      allSkillText.includes(`brain/domains/${id}/state.md`),
      `expected at least one system skill to write back brain/domains/${id}/state.md`,
    );
  }
});
