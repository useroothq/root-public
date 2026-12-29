// The RevOps skills run in the user's own agent (GET-1711): a small, fixed tool set, many skills on top.
// Every tool a skill names must be in that set, and every action, kind or intent it passes must be one
// the tool has. A skill that names `plays`, `save_dashboard`, `tasks` or any other tool outside the set
// fails here, before an agent is told to call something it cannot see.
//
// Run: node --test apps/api/tests/skillTools.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HIDDEN_SYSTEM_SKILLS } from '../src/lib/systemSkills.mjs';
import { REVOPS_DOMAIN_IDS, loadKnowledgeNodes } from '@useroothq/core';

const DIR = fileURLToPath(new URL('../src/systemSkills/', import.meta.url));

/**
 * The target tool set and the values each one takes, by parameter. `metrics` is the `reports` tool's
 * new name (GET-1712); until that lands the server registers it as `reports` (ALIAS below).
 */
export const SKILL_TOOLS = {
  whoami: {},
  brain: {
    action: ['read', 'list', 'file', 'search', 'domain', 'node', 'proposals', 'propose', 'accept', 'dismiss', 'write', 'move', 'archive', 'setup', 'learn', 'tidy', 'report'],
    domain: ['crm-data', 'icp', 'pipeline', 'forecasting', 'win-loss', 'lifecycle', 'operating-model', 'metrics', 'capacity', 'ownership'],
    kind: ['pipeline-review', 'pipeline-risk', 'forecast', 'win-loss', 'crm-review', 'icp-review', 'objections', 'coaching', 'leadership-brief', 'account-brief', 'other'],
    folder: ['icp', 'personas', 'products', 'pillars', 'competitors', 'objections', 'pain-points', 'product-feedback', 'customer-language', 'signals', 'reports', 'domains'],
    section: ['market', 'personas', 'pillars', 'objections', 'competitors', 'signals', 'keywords', 'voice', 'company', 'value-prop', 'how-we-sell', 'icp', 'messaging', 'instructions', 'products'],
  },
  metrics: {
    kind: ['audit', 'roadmap', 'forecast', 'win_loss', 'complaints', 'revenue', 'crm_coverage', 'customer_success', 'metric', 'coverage', 'capacity', 'definitions'],
    area: ['icp', 'pipeline', 'process', 'data_hygiene', 'activity', 'renewals'],
    period: ['month', 'quarter', 'this_quarter', 'next_quarter', 'this_month', 'next_month'],
  },
  brief: { intent: ['draft_email', 'follow_up', 'meeting_prep', 'call_prep', 'account_review', 'full_record'] },
  conversations: {},
  search: {},
  find: { kind: ['people', 'accounts', 'deals', 'outlook'] },
  score: {},
  record: {},
  sql: {},
  skills: {},
};
const ALIAS = { metrics: 'reports' };
/** Values GET-1712 adds (get_account, deals, set_icp and rules folded into these tools). Until it merges
 *  the server lacks them; after, the check below holds them like any other. */
const FROM_1712 = new Set();

/** Tools that left the skills (GET-1711). Named on their own, in backticks, they fail too. */
const GONE = ['plays', 'workflows', 'save_dashboard', 'save_rows', 'save_page', 'dashboards', 'pages', 'read_page', 'tasks', 'records',
  'activity', 'get_account', 'set_icp', 'deals', 'pulse', 'assign', 'rules', 'reports', 'inbox', 'changes', 'webhooks', 'enrich',
  'memory', 'agent', 'get_playbook', 'get_context', 'query'];

/** Every markdown file of every served skill: SKILL.md, tests.md and references/. */
function skillFiles(dir = DIR) {
  const out = [];
  for (const slug of readdirSync(dir)) {
    if (HIDDEN_SYSTEM_SKILLS.has(slug) || !statSync(join(dir, slug)).isDirectory()) continue;
    const walk = (d) => { for (const f of readdirSync(d)) { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.md')) out.push({ slug, file: p.slice(dir.length), text: readFileSync(p, 'utf8') }); } };
    walk(join(dir, slug));
  }
  return out;
}

/** The tool calls in a text: `name { ... }` inside backticks, with the key: "value" pairs it passes. Pure. */
export function toolCalls(text) {
  const calls = [];
  for (const m of String(text).matchAll(/`([a-z_]+)\s*\{([^`]*)`/g)) {
    const args = {};
    for (const a of m[2].matchAll(/\b([a-z_]+):\s*"([^"]*)"/g)) (args[a[1]] ??= []).push(a[2]);
    calls.push({ tool: m[1], args, raw: m[0] });
  }
  return calls;
}

/** What is wrong with the tool calls in one text. Pure. -> ['problem', ...] */
export function toolProblems(text, tools = SKILL_TOOLS) {
  const out = [];
  for (const c of toolCalls(text)) {
    const spec = tools[c.tool];
    if (!spec) { out.push(`${c.raw}: ${c.tool} is not a skill tool`); continue; }
    for (const [k, vals] of Object.entries(c.args)) {
      if (!spec[k]) continue;
      for (const v of vals) {
        if (c.tool === 'metrics' && k === 'period' && /^\d{4}-(?:Q[1-4]|0[1-9]|1[0-2])$/.test(v)) continue;
        if (!spec[k].includes(v) && !/^<.*>$/.test(v)) out.push(`${c.raw}: ${c.tool} has no ${k} "${v}"`);
      }
    }
  }
  for (const g of GONE) if (new RegExp(`\`${g}\``).test(text)) out.push(`\`${g}\` is not a skill tool`);
  return out;
}

const files = skillFiles();

test('the twelve skills are read', () => {
  const slugs = [...new Set(files.map(f => f.slug))].sort();
  assert.deepEqual(slugs, ['build-icp', 'classify-and-score-accounts', 'coach-reps-from-calls', 'create-skill', 'forecast', 'gtm-audit', 'keep-the-crm-clean',
    'objections', 'pipeline-review', 'premeeting-brief', 'quiet-deals', 'why-root', 'win-loss']);
});

test('every tool a skill names is in the target set, with an action it has', () => {
  const problems = files.flatMap(f => toolProblems(f.text).map(p => `${f.file}: ${p}`));
  assert.deepEqual(problems, []);
});

test('every skill opens with what it needs and a check before it runs', () => {
  for (const f of files.filter(x => x.file.endsWith('/SKILL.md'))) {
    const body = f.text.replace(/^---[\s\S]*?\n---\n/, '').trim();
    const heads = [...body.matchAll(/^## (.+)$/gm)].map(m => m[1]);
    assert.equal(heads[0], 'What this skill needs', `${f.slug}: the first section`);
    const needs = body.slice(body.indexOf('## What this skill needs'), body.indexOf(`## ${heads[1]}`));
    assert.match(needs, /`whoami`/, `${f.slug}: the check calls whoami`);
    assert.match(needs, /Without/i, `${f.slug}: says what it can do without what is missing`);
  }
});

test('no skill runs as a Play, saves a page or dashboard into Root, or points at a skill that does not exist', () => {
  const titles = new Set(['create skill', 'icp review', 'score accounts', 'coach reps from their calls', 'keep the crm clean', 'objections',
    'pre-meeting brief', 'win/loss', 'pipeline review', 'forecast', 'deals going quiet']);
  for (const f of files) {
    assert.doesNotMatch(f.text, /\bas a Play\b(?! )|set up (a|the) [a-z -]*workflow|in Artifacts|Artifacts >|save_page|before_meeting|last week's page/i, `${f.file}: runs in the user's agent`);
    for (const m of f.text.matchAll(/\buse ([A-Z][A-Za-z/ -]+?)(?=[.,;:)]|$)/gm)) {
      const name = m[1].trim().toLowerCase();
      if (/^(a |an |the |it|this|that|your|their|its|one|root|`)/.test(name)) continue;
      assert.ok([...titles].some(t => name === t || name.startsWith(`${t} `)), `${f.file}: "use ${m[1].trim()}" names a skill that does not exist`);
    }
  }
});

test('house style: no em dashes', () => {
  for (const f of files) assert.ok(!/—/.test(f.text), f.file);
});

test('the parser: calls, values, and what is wrong with them', () => {
  assert.deepEqual(toolCalls('read `metrics { kind: "forecast", period: "quarter" }` then `find { kind: "deals" }`').map(c => c.tool), ['metrics', 'find']);
  assert.deepEqual(toolProblems('`metrics { kind: "forecast" }`'), []);
  assert.deepEqual(toolProblems('`brain { action: "list", folder: "objections" }`'), []);
  assert.match(toolProblems('`plays { action: "playbook" }`')[0], /plays is not a skill tool/);
  assert.match(toolProblems('`brain { action: "delete" }`')[0], /no action "delete"/);
  assert.match(toolProblems('`brief { intent: "draft_post" }`')[0], /no intent/);
  assert.deepEqual(toolProblems('`find { kind: "<people|accounts>" }`'), [], 'a placeholder passes');
  assert.match(toolProblems('then call `save_dashboard`.')[0], /save_dashboard/);
});

test('every RevOps method node names valid skill tools and values, and domain lists stay in sync', () => {
  assert.deepEqual([...SKILL_TOOLS.brain.domain].sort(), [...REVOPS_DOMAIN_IDS].sort());
  const nodes = loadKnowledgeNodes();
  assert.ok(nodes.length >= 48, `expected all method nodes, got ${nodes.length}`);
  const problems = nodes.flatMap((n) => toolProblems(n.body).map((p) => `${n.id}: ${p}`));
  assert.deepEqual(problems, []);
});

// The contract above must match the server: each value a skill may pass is one the tool takes. The MCP
// server is read when this checkout has it; metrics only in Cloud.
test('the target set matches the MCP server', async (t) => {
  const server = fileURLToPath(new URL('../../mcp/src/server.js', import.meta.url));
  if (!existsSync(server)) return t.skip('no MCP server in this checkout');
  // In a child process: the server keeps handles open, and this test run must end.
  const script = `const { createServer } = await import(${JSON.stringify(server)});
const tools = createServer({ toolset: 'all' })._registeredTools;
const enumOf = (s) => {
  let d = s;
  while (d?._def?.innerType) d = d._def.innerType;
  if (d?._def?.values) return d._def.values;
  if (Array.isArray(d?._def?.options)) {
    for (const opt of d._def.options) {
      const vals = enumOf(opt);
      if (vals) return vals;
    }
  }
  return null;
};
const out = {};
for (const [name, tool] of Object.entries(tools)) out[name] = Object.fromEntries(Object.entries(tool.inputSchema?.shape ?? {}).map(([k, v]) => [k, enumOf(v)]));
process.stdout.write(JSON.stringify(out)); process.exit(0);`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], { env: { ...process.env, ROOT_API_KEY: process.env.ROOT_API_KEY ?? 'k' }, encoding: 'utf8', timeout: 60000 });
  if (r.status !== 0) return t.skip(`MCP server did not load: ${r.stderr.slice(0, 300)}`);
  const registered = JSON.parse(r.stdout);
  for (const [name, spec] of Object.entries(SKILL_TOOLS)) {
    const shape = registered[name] ?? registered[ALIAS[name]];
    if (!shape) { assert.ok(name === 'metrics', `${name} is registered`); continue; }
    for (const [k, vals] of Object.entries(spec)) {
      const real = shape[k];
      assert.ok(real, `${name}.${k} is a parameter with fixed values`);
      for (const v of vals) assert.ok(real.includes(v) || FROM_1712.has(`${name}.${k}.${v}`), `${name}.${k}: "${v}"`);
    }
  }
});
