// RevOps method nodes (GET-1922): small, single-concept knowledge files in the repo, organized by
// RevOps domain (packages/core/src/knowledge/nodes/<domain>/<slug>.md).
//
// The split (GET-1920):
//   - Code owns formulas and thresholds (packages/core/src/metrics/, apps/api/src/lib/gtmAudit/rules.mjs).
//   - The Brain owns company choices and domain memory (brain/TARGETS.md, brain/domains/<id>/).
//   - Nodes own the method: what question a concept answers, how to read Root's numbers, its limits,
//     and sources tagged [fact], [benchmark] or [opinion]. A node never redefines a formula.

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRevopsDomain, REVOPS_DOMAIN_IDS } from '../revopsDomains.mjs';
import { METRICS } from '../metrics/index.mjs';

export const NODE_SECTIONS = Object.freeze(['Question', 'Method', 'Limits', 'Sources']);
export const SOURCE_TAGS = Object.freeze(['fact', 'benchmark', 'opinion']);

const FM = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/;
const NODE_ID = /^([a-z0-9-]+)\/([a-z0-9-]+)$/;

/** Locate the nodes directory whether running from src/ or compiled dist/. */
export function defaultNodesDir() {
  const here = dirname(fileURLToPath(import.meta.url));
  const local = join(here, 'nodes');
  if (existsSync(local)) return local;
  const fromDist = resolve(here, '../../src/knowledge/nodes');
  if (existsSync(fromDist)) return fromDist;
  return local;
}

function parseInlineList(raw) {
  const s = String(raw ?? '').trim();
  if (!s || s === '[]') return [];
  const inner = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s;
  return inner.split(',').map(x => x.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
}

/** Parse one node markdown file into metadata, sections and raw body. Pure. */
export function parseNodeMarkdown(text, fallbackId = null) {
  const raw = String(text ?? '').replace(/^\uFEFF/, '');
  const m = FM.exec(raw);
  const meta = {};
  if (m) {
    for (const line of m[1].split(/\r?\n/)) {
      const kv = /^([a-z_]+):\s*(.*)$/.exec(line.trim());
      if (!kv) continue;
      const [, key, val] = kv;
      if (['metrics', 'checks', 'brain_files', 'related'].includes(key)) {
        meta[key] = parseInlineList(val);
      } else {
        meta[key] = val.trim().replace(/^["']|["']$/g, '');
      }
    }
  }
  const body = (m ? raw.slice(m[0].length) : raw).trim();

  // Split H2 sections (## Heading)
  const sections = {};
  let current = null;
  let buf = [];
  for (const line of body.split(/\r?\n/)) {
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2) {
      if (current) sections[current] = buf.join('\n').trim();
      current = h2[1];
      buf = [];
    } else if (current) {
      buf.push(line);
    }
  }
  if (current) sections[current] = buf.join('\n').trim();

  return {
    id: meta.id ?? fallbackId ?? null,
    domain: meta.domain ?? null,
    title: meta.title ?? null,
    question: meta.question ?? null,
    metrics: meta.metrics ?? [],
    checks: meta.checks ?? [],
    brain_files: meta.brain_files ?? [],
    related: meta.related ?? [],
    sections,
    body,
    raw,
  };
}

/** Validate a parsed node against the locked GET-1922 format. Returns an array of error strings (empty = valid). Pure. */
export function validateNode(node, { metricKeys = Object.keys(METRICS), allNodeIds = null } = {}) {
  const errors = [];
  if (!node || typeof node !== 'object') return ['node is missing'];
  const idMatch = NODE_ID.exec(String(node.id ?? ''));
  if (!idMatch) errors.push(`invalid id "${node.id}" (expected <domain>/<slug>)`);
  if (!isRevopsDomain(node.domain)) {
    errors.push(`unknown domain "${node.domain}" (expected one of ${REVOPS_DOMAIN_IDS.join(', ')})`);
  } else if (idMatch && idMatch[1] !== node.domain) {
    errors.push(`id prefix "${idMatch[1]}" does not match domain "${node.domain}"`);
  }
  if (!node.title) errors.push('missing title');
  if (!node.question) errors.push('missing question');

  const metricSet = new Set(metricKeys);
  for (const key of node.metrics ?? []) {
    if (!metricSet.has(key)) errors.push(`unknown metric "${key}" in metrics list`);
  }
  if (allNodeIds) {
    const idSet = new Set(allNodeIds);
    for (const rel of node.related ?? []) {
      if (!idSet.has(rel)) errors.push(`unknown related node "${rel}"`);
    }
  }

  for (const sec of NODE_SECTIONS) {
    if (!node.sections?.[sec]) errors.push(`missing or empty section "## ${sec}"`);
  }

  // Every bullet in ## Sources must be tagged [fact], [benchmark] or [opinion].
  const sourcesText = node.sections?.Sources ?? '';
  const sourceBullets = sourcesText.split(/\r?\n/).map(l => l.trim()).filter(l => l.startsWith('- '));
  if (!sourceBullets.length) {
    errors.push('Sources section must contain at least one bullet');
  } else {
    for (const b of sourceBullets) {
      if (!/^-\s+\[(fact|benchmark|opinion)\]\s+\S/.test(b)) {
        errors.push(`source bullet must start with [fact], [benchmark] or [opinion]: "${b.slice(0, 60)}"`);
      }
    }
  }

  // House style: no em dashes.
  if (String(node.raw ?? '').includes('\u2014')) {
    errors.push('node contains an em dash (house style forbids em dashes)');
  }

  return errors;
}

let cached = null;

/** Load all RevOps method nodes from disk. Cached for the default directory. */
export function loadKnowledgeNodes(dir = defaultNodesDir()) {
  if (dir === defaultNodesDir() && cached) return cached;
  const nodes = [];
  if (!existsSync(dir)) return nodes;
  for (const domainDir of readdirSync(dir).sort()) {
    const fullDomain = join(dir, domainDir);
    if (!statSync(fullDomain).isDirectory()) continue;
    for (const file of readdirSync(fullDomain).sort()) {
      if (!file.endsWith('.md')) continue;
      const slug = file.slice(0, -3);
      const fallbackId = `${domainDir}/${slug}`;
      const text = readFileSync(join(fullDomain, file), 'utf8');
      nodes.push(parseNodeMarkdown(text, fallbackId));
    }
  }
  if (dir === defaultNodesDir()) cached = nodes;
  return nodes;
}

/** List summary metadata for all nodes in one RevOps domain. */
export function listDomainNodes(domainId, dir = defaultNodesDir()) {
  const id = String(domainId ?? '').trim().toLowerCase();
  if (!isRevopsDomain(id)) return [];
  return loadKnowledgeNodes(dir)
    .filter(n => n.domain === id)
    .map(n => ({
      id: n.id,
      title: n.title,
      question: n.question,
      metrics: n.metrics,
      checks: n.checks,
      brain_files: n.brain_files,
    }));
}

/** Read one method node by its id (e.g. "pipeline/pipeline-coverage"), or null if not found. */
export function getKnowledgeNode(nodeId, dir = defaultNodesDir()) {
  const id = String(nodeId ?? '').trim().toLowerCase();
  return loadKnowledgeNodes(dir).find(n => n.id === id) ?? null;
}
