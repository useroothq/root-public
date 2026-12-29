// Company domain memory (GET-1923): one folder per RevOps domain under brain/domains/<id>/,
// always with the same three files:
//
//   brain/domains/<id>/state.md      Where we stand: current baseline, open gaps, what moved
//   brain/domains/<id>/decisions.md  What we decided: confirmed team decisions and check-back dates
//   brain/domains/<id>/hearing.md    What we're hearing: recurring evidence from calls and reviews
//
// One read (`readDomainMemory`) loads a domain's metadata and all three files in a single call,
// returning templates for any file not yet written so an agent can propose updates without guessing
// the layout. Evidence rules follow each domain's `fed_by` setting in revopsDomains.mjs.

import { REVOPS_DOMAINS, REVOPS_DOMAIN_IDS, revopsDomain, isRevopsDomain } from '../revopsDomains.mjs';
import { listDomainNodes } from '../knowledge/nodes.mjs';
import { parseFile } from './markdown.mjs';

/** Root folder for per-domain company memory in the GTM Brain. */
export const DOMAINS_DIR = 'brain/domains';

/** The three standard memory files every RevOps domain shares, in reading order. */
export const DOMAIN_MEMORY_SLOTS = Object.freeze([
  Object.freeze({
    key: 'state',
    file: 'state.md',
    title: 'Where we stand',
    about: 'Current baseline, open gaps, and what moved since last time',
  }),
  Object.freeze({
    key: 'decisions',
    file: 'decisions.md',
    title: 'What we decided',
    about: 'Confirmed team decisions, who decided, why, and when to check back',
  }),
  Object.freeze({
    key: 'hearing',
    file: 'hearing.md',
    title: "What we're hearing",
    about: 'Recurring themes and evidence from conversations and reviews',
  }),
]);

export const DOMAIN_MEMORY_SLOT_KEYS = Object.freeze(DOMAIN_MEMORY_SLOTS.map(s => s.key));
const SLOT_BY_KEY = new Map(DOMAIN_MEMORY_SLOTS.map(s => [s.key, s]));

/** The Brain path for one domain memory slot, e.g. brain/domains/pipeline/state.md. Null when invalid. Pure. */
export function domainMemoryPath(domainId, slotKey) {
  const id = String(domainId ?? '').trim().toLowerCase();
  const slot = SLOT_BY_KEY.get(String(slotKey ?? '').trim().toLowerCase());
  if (!isRevopsDomain(id) || !slot) return null;
  return `${DOMAINS_DIR}/${id}/${slot.file}`;
}

/** All three Brain paths for a RevOps domain ({ state, decisions, hearing }), or null for an unknown id. Pure. */
export function domainMemoryPaths(domainId) {
  const id = String(domainId ?? '').trim().toLowerCase();
  if (!isRevopsDomain(id)) return null;
  return {
    state: `${DOMAINS_DIR}/${id}/state.md`,
    decisions: `${DOMAINS_DIR}/${id}/decisions.md`,
    hearing: `${DOMAINS_DIR}/${id}/hearing.md`,
  };
}

/** Parse a Brain path back into { domainId, slot }, or null if it is not a domain memory file. Pure. */
export function parseDomainMemoryPath(path) {
  const m = /^brain\/domains\/([a-z0-9-]+)\/(state|decisions|hearing)\.md$/i.exec(String(path ?? '').trim());
  if (!m) return null;
  const domainId = m[1].toLowerCase();
  const slot = m[2].toLowerCase();
  return isRevopsDomain(domainId) ? { domainId, slot } : null;
}

function evidenceRuleFor(fedBy) {
  if (fedBy === 'own_company') {
    return 'Evidence rule: own-company only (internal calls, Slack, chat and your own audits; never buyer pain from sales calls).';
  }
  if (fedBy === 'buyers') {
    return 'Evidence rule: buyer evidence (what prospects and customers say on calls and emails, with source and date).';
  }
  return 'Evidence rule: both own-company and buyer evidence, always labelled with source and date.';
}

/** Empty starting template for one domain memory slot. Never invents facts or decisions. Pure. */
export function domainMemoryTemplate(domainId, slotKey) {
  const domain = revopsDomain(String(domainId ?? '').trim().toLowerCase());
  const slot = SLOT_BY_KEY.get(String(slotKey ?? '').trim().toLowerCase());
  if (!domain || !slot) return null;

  const header = [
    '---',
    `title: "${domain.name}: ${slot.title}"`,
    `domain: ${domain.id}`,
    `slot: ${slot.key}`,
    '---',
    '',
    `# ${domain.name}: ${slot.title}`,
    '',
  ];

  if (slot.key === 'state') {
    return [
      ...header,
      `Current baseline for ${domain.name.toLowerCase()}. Updated after each review or audit with the date and what moved since last time.`,
      '',
      '## Baseline',
      '',
      '## Open gaps',
      '',
      '## What moved',
      '',
    ].join('\n');
  }

  if (slot.key === 'decisions') {
    return [
      ...header,
      `Confirmed team decisions for ${domain.name.toLowerCase()}. Record only decisions a person confirmed, never guesses.`,
      '',
      '| Date | Decision | Confirmed by | Why | Check back |',
      '| --- | --- | --- | --- | --- |',
      '',
    ].join('\n');
  }

  return [
    ...header,
    `Recurring themes and evidence for ${domain.name.toLowerCase()}. ${evidenceRuleFor(domain.fed_by)}`,
    '',
    '## Themes',
    '',
  ].join('\n');
}

/** Render one readable digest for a domain memory payload. Pure. */
export function formatDomainMemoryText(payload) {
  if (!payload?.domain) return '';
  const { domain, memory, summary, nodes = [] } = payload;
  const lines = [
    `# Domain: ${domain.name} (${domain.id})`,
    domain.description,
    `${evidenceRuleFor(domain.fed_by)}`,
    `Memory: ${summary.populated_slots}/${summary.total_slots} files written${summary.last_updated ? ` (last updated ${summary.last_updated})` : ''}.`,
  ];

  if (nodes.length) {
    lines.push('', `## Method nodes (${nodes.length})`);
    for (const n of nodes) {
      lines.push(`- ${n.title} [${n.id}]: ${n.question}`);
    }
    lines.push('Open a node with brain { action: "node", id: "<id>" } for the full method, limits and sources.');
  }

  for (const slot of DOMAIN_MEMORY_SLOTS) {
    const entry = memory[slot.key];
    lines.push('', `## ${slot.title} [${entry.path}]`);
    if (entry.exists && entry.body) {
      lines.push(entry.body.trim());
    } else {
      lines.push(`(Not written yet. Propose this file at ${entry.path} when you have confirmed evidence or a baseline.)`);
    }
  }
  return lines.join('\n');
}

/**
 * One-read-per-domain (GET-1923): load a domain's metadata and all three memory files
 * (`state.md`, `decisions.md`, `hearing.md`) in a single read. Never throws on missing files.
 * Returns null for an unknown domain id.
 */
export async function readDomainMemory(db, workspaceId, domainId, { loadFile = null } = {}) {
  const id = String(domainId ?? '').trim().toLowerCase();
  const domain = revopsDomain(id);
  if (!domain) return null;

  const paths = domainMemoryPaths(id);
  const fetchOne = loadFile ?? (async (path) => {
    const r = await db.from('workspace_context_files')
      .select('path, body, updated_at')
      .eq('workspace_id', workspaceId)
      .eq('path', path)
      .limit(1)
      .maybeSingle();
    if (r?.error) throw new Error(r.error.message ?? String(r.error));
    return r?.data ?? null;
  });

  const rows = await Promise.all(DOMAIN_MEMORY_SLOTS.map(slot => fetchOne(paths[slot.key])));
  const memory = {};
  let populated = 0;
  let lastUpdated = null;

  for (let i = 0; i < DOMAIN_MEMORY_SLOTS.length; i++) {
    const slot = DOMAIN_MEMORY_SLOTS[i];
    const row = rows[i];
    const archived = Boolean(row && typeof row.body === 'string' && parseFile(row.body).meta?.status === 'archived');
    const exists = !!(row && !archived && typeof row.body === 'string' && row.body.trim());
    const updated = row?.updated_at ? String(row.updated_at).slice(0, 10) : null;
    if (exists) {
      populated++;
      if (updated && (!lastUpdated || updated > lastUpdated)) lastUpdated = updated;
    }
    memory[slot.key] = {
      path: paths[slot.key],
      title: slot.title,
      about: slot.about,
      exists,
      version: exists ? (row.version ?? 1) : null,
      updated: exists ? updated : null,
      body: exists ? row.body : null,
      ...(exists ? {} : { template: domainMemoryTemplate(id, slot.key) }),
    };
  }

  const summary = { populated_slots: populated, total_slots: DOMAIN_MEMORY_SLOTS.length, last_updated: lastUpdated };
  const nodes = listDomainNodes(id);
  const payload = {
    domain: { id: domain.id, name: domain.name, description: domain.description, fed_by: domain.fed_by },
    paths,
    memory,
    nodes,
    summary,
  };
  return { ...payload, text: formatDomainMemoryText(payload) };
}

export { REVOPS_DOMAINS, REVOPS_DOMAIN_IDS };
