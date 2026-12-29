// GET-1922: RevOps method node format, validation, and Pipeline nodes.
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  loadKnowledgeNodes,
  listDomainNodes,
  getKnowledgeNode,
  parseNodeMarkdown,
  validateNode,
} from '../dist/knowledge/nodes.mjs';
import { readDomainMemory } from '../dist/brain/domains.mjs';
import { REVOPS_DOMAIN_IDS } from '../dist/revopsDomains.mjs';
import * as core from '../dist/index.js';

test('every method node in the repo passes the locked GET-1922 format', () => {
  const nodes = loadKnowledgeNodes();
  assert.ok(nodes.length >= 48, `expected at least 48 nodes across 10 domains, got ${nodes.length}`);
  const allIds = nodes.map(n => n.id);
  for (const node of nodes) {
    const errors = validateNode(node, { allNodeIds: allIds });
    assert.deepEqual(errors, [], `node ${node.id} failed validation: ${errors.join('; ')}`);
  }
  // Every one of the ten RevOps domains must have at least 4 method nodes.
  for (const domainId of REVOPS_DOMAIN_IDS) {
    const domNodes = listDomainNodes(domainId);
    assert.ok(domNodes.length >= 4, `domain "${domainId}" has only ${domNodes.length} nodes (expected >= 4)`);
  }
});

test('Pipeline domain lists all seven method nodes and each can be opened by id', () => {
  const list = listDomainNodes('pipeline');
  assert.deepEqual(list.map(n => n.id), [
    'pipeline/deal-slippage',
    'pipeline/pipeline-coverage',
    'pipeline/pipeline-creation',
    'pipeline/pipeline-hygiene',
    'pipeline/quiet-deals',
    'pipeline/sales-capacity',
    'pipeline/stage-conversion',
  ]);
  const cov = getKnowledgeNode('pipeline/pipeline-coverage');
  assert.equal(cov.title, 'Pipeline coverage');
  assert.ok(cov.metrics.includes('pipeline_coverage'));
  assert.ok(cov.checks.includes('PIPE-02'));
  assert.equal(getKnowledgeNode('pipeline/does-not-exist'), null);
});

test('validateNode catches unknown metrics, untagged sources, missing sections and em dashes', () => {
  const bad = parseNodeMarkdown([
    '---',
    'id: pipeline/bad-node',
    'domain: pipeline',
    'title: Bad',
    'question: Why?',
    'metrics: [not_a_real_metric]',
    '---',
    '# Bad',
    '## Question',
    'Has an em dash \u2014 here.',
    '## Method',
    'Do X.',
    '## Sources',
    '- Untracked source without tag.',
  ].join('\n'));
  const errors = validateNode(bad);
  assert.ok(errors.some(e => e.includes('unknown metric')));
  assert.ok(errors.some(e => e.includes('missing or empty section "## Limits"')));
  assert.ok(errors.some(e => e.includes('must start with [fact], [benchmark] or [opinion]')));
  assert.ok(errors.some(e => e.includes('em dash')));
});

test('readDomainMemory includes the domain method nodes in payload and text digest', async () => {
  const res = await readDomainMemory({}, 'ws', 'pipeline', { loadFile: async () => null });
  assert.equal(res.nodes.length, 7);
  assert.match(res.text, /## Method nodes \(7\)/);
  assert.match(res.text, /Pipeline coverage \[pipeline\/pipeline-coverage\]/);
  assert.equal(typeof core.getKnowledgeNode, 'function');
  assert.equal(typeof core.listDomainNodes, 'function');
});
