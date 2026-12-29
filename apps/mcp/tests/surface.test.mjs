// The surface is a locked decision, so it gets a test rather than a sentence.
//
// It drifted for weeks — the README said eight primitives, a comment said ten, the set held
// thirteen — and nobody noticed because nothing compared them. A lock whose value nobody can
// state is not a lock, so the count now lives in exactly one place and this fails if a tool is
// added without the decision being made deliberately.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

// Update this list ONLY alongside a deliberate decision to widen the surface, and say why in the
// commit. The bar: a capability that cannot fold into an existing primitive.
// The documented core (2026-09-30): one tool per door of the public API, listed FIRST in
// PLUGIN_TOOLS so tools/list leads with them. Tools from their own module (src/metricsTools.js) are
// not in this literal set.
// The everyday set (GET-1712), listed by default and in this order. The tool list was about 22k tokens
// of the user's agent's context; this set is about half that. metrics and audit_answers come from
// their own module (src/metricsTools.js), so they are not in this literal set.
const DOCUMENTED = ['whoami', 'brain', 'brief', 'search', 'find', 'conversations', 'documents', 'workflows', 'tasks', 'score', 'record', 'sql', 'skills'];
// Off the default list since GET-1712, listed and served with toolset=all. Their routes are untouched.
const UNLISTED = ['activity', 'inbox', 'assign', 'records', 'webhooks', 'rules'];
const EXPECTED = [...DOCUMENTED, ...UNLISTED];

async function pluginTools() {
  const src = await readFile(join(here, '..', 'src', 'server.js'), 'utf8');
  const block = src.match(/PLUGIN_TOOLS = new Set\(\[([\s\S]*?)\]\)/);
  assert.ok(block, 'PLUGIN_TOOLS must stay a literal set — it is the only statement of the surface');
  return [...block[1].replace(/\/\/.*$/gm, '').matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
}

test('the surface is exactly the agreed set', async () => {
  assert.deepEqual([...await pluginTools()].sort(), [...EXPECTED].sort());
});

test('the documented core comes first', async () => {
  const tools = await pluginTools();
  assert.deepEqual(tools.slice(0, DOCUMENTED.length).sort(), [...DOCUMENTED].sort());
});

test('package.json and SERVER_VERSION agree', async () => {
  // They drifted the moment a rename bumped one and not the other, and the publish failed with
  // "cannot publish over 0.69.0" — which is the GOOD outcome. The bad one is a package that
  // ships announcing a version it is not, so `npm view` and what the server reports disagree and
  // nobody can tell which build a workspace is actually running.
  const pkg = JSON.parse(await readFile(join(here, '..', 'package.json'), 'utf8'));
  const src = await readFile(join(here, '..', 'src', 'server.js'), 'utf8');
  const declared = src.match(/SERVER_VERSION = "([^"]+)"/)?.[1];
  assert.equal(declared, pkg.version, 'bump both, or neither');
});

test('every tool in the set is actually registered', async () => {
  const { createServer } = await import('../src/server.js');
  const names = Object.keys(createServer({ toolset: 'all' })._registeredTools);
  for (const name of await pluginTools()) assert.ok(names.includes(name), `${name} is allowlisted but never registered`);
});

test('there is no start tool: a new workspace begins with the GTM Brain setup (GET-1421)', async () => {
  const { createServer, SERVER_INSTRUCTIONS } = await import('../src/server.js');
  const server = createServer();
  assert.equal(server._registeredTools.start, undefined);
  assert.equal(server._registeredPrompts.start, undefined);
  assert.match(SERVER_INSTRUCTIONS, /brain \{ action: "setup" \}/);
});

test('a member is offered no operator tools, and an admin all of them (GET-1121)', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { createServer } = await import('../src/server.js');
  const names = (opts) => Object.keys(createServer({ toolset: 'all', ...opts })._registeredTools);
  const admin = names({}), all = new Set(admin);
  for (const t of ['assign', 'webhooks']) all.delete(t);
  const member = names({ tools: all });
  for (const t of ['assign', 'webhooks']) {
    assert.ok(admin.includes(t), t);
    assert.ok(!member.includes(t), t);
  }
  assert.ok(member.includes('skills') && member.includes('brief'));
});

test('a person\'s skills are listed as prompts, and nobody else gets them (GET-1131)', async () => {
  const { createServer } = await import('../src/server.js');
  const names = (opts) => Object.keys(createServer(opts)._registeredPrompts);
  assert.deepEqual(names({}), []);
  assert.deepEqual(names({ skills: [{ id: 's', title: 'Call prep' }] }), ['call-prep']);
});

// GET-1287, GET-1712: the everyday set by default, listed AND served; the rest only with toolset=all.
test('the default toolset lists and serves the everyday set; all adds the rest', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { createServer, CORE_TOOLS } = await import('../src/server.js');
  const every = new Set(Object.keys(createServer({ toolset: 'all' })._registeredTools));
  const listed = Object.keys(createServer({ tools: every })._registeredTools);
  assert.deepEqual(listed.sort(), [...CORE_TOOLS].filter((t) => every.has(t)).sort());
  // A call by name (tools is null) reaches the same set, not more.
  assert.deepEqual(Object.keys(createServer()._registeredTools).sort(), listed.sort());
  for (const t of UNLISTED) {
    assert.ok(!listed.includes(t), `${t} is off the default list`);
    assert.ok(every.has(t), `${t} is served with toolset=all`);
  }
  // Folded and retired names are never registered under their own name, with any toolset.
  for (const t of ['context', 'get_account', 'deals', 'pulse', 'set_icp', 'reports', 'audit_answers', 'api_search', 'execute']) assert.ok(!every.has(t), t);
});

// GET-1744: an agent can suggest archiving Brain files (never delete them); the person accepts it in the app.
test('brain has the archive action, with the files and a reason', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { createServer } = await import('../src/server.js');
  const brain = createServer()._registeredTools.brain;
  const shape = brain.inputSchema?.shape ?? brain.inputSchema?.def?.shape ?? {};
  assert.ok(shape.action.safeParse('archive').success, 'archive is a brain action');
  assert.ok(shape.paths.safeParse(['brain/personas/fleet-manager.md']).success, 'paths names the files');
  assert.match(brain.description, /'archive' \{ paths, reason \}/);
  assert.match(brain.description, /kept and can be restored/);
});

// GET-1839: counting and linking questions are one GROUP BY over the facts view, so the sql tool names it
// with its columns and shows the two questions it exists for.
test('sql names the facts view, its columns and two example questions', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { createServer } = await import('../src/server.js');
  const sql = createServer()._registeredTools.sql;
  assert.match(sql.description, /\bfacts\(fact_id, entity_id, entity_type, person_id, person_name, account_id, account_name/);
  for (const col of ['deal_outcome', 'category', 'competitor', 'quote', 'speaker_role', 'said_at', 'source_kind', 'replaces', 'theme_id', 'theme_name']) {
    assert.match(sql.description, new RegExp(`\\b${col}\\b`), col);
  }
  assert.match(sql.description, /count\(distinct account_id\)[\s\S]*date_trunc\('quarter', now\(\)\)/, 'complaints by account this quarter');
  assert.match(sql.description, /category = 'primary_reason' and deal_outcome = 'lost'/, 'lost deals by competitor');
});

// GET-1846: "what do customers complain about most" is a count first (metrics complaints, or facts by
// theme), and transcripts are read only to quote.
test('sql and metrics send "complain about most" to the counts first, transcripts only to quote', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { createServer } = await import('../src/server.js');
  const tools = createServer()._registeredTools;
  for (const name of ['sql', 'metrics']) {
    const d = tools[name].description;
    assert.match(d, /complain about[\s\S]*most/i, name);
    assert.match(d, /transcripts only to quote/, name);
  }
  assert.match(tools.sql.description, /metrics \{ kind: 'complaints' \} first/);
  assert.match(tools.sql.description, /theme_name, when the facts view has it/);
});

test('the default list is about half the tokens it was (GET-1712)', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { createServer } = await import('../src/server.js');
  const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
  const { InMemoryTransport } = await import('@modelcontextprotocol/sdk/inMemory.js');
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createServer({ tools: new Set(Object.keys(createServer({ toolset: 'all' })._registeredTools)) }).connect(a);
  const c = new Client({ name: 'measure', version: '0' });
  await c.connect(b);
  const { tools } = await c.listTools();
  await c.close();
  const tokens = Math.round(JSON.stringify(tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }))).length / 4);
  // Was about 22,900 with 26 tools. Widened deliberately for documents, workflows (GET-1941), and tasks (GET-1943).
  assert.ok(tokens < 13500, `tools/list is ~${tokens} tokens`);
});

// GET-1386: a fresh Claude Code agent told to open my_desk { skill } found no my_desk. Claude Code calls
// only tools it is shown, so every tool the instructions, the server description or a System skill tells
// the agent to call must be in the default list.
test('a default tools/list includes skills, described as where the skills are, found by topic', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { createServer } = await import('../src/server.js');
  const every = new Set(Object.keys(createServer({ toolset: 'all' })._registeredTools));
  const listed = createServer({ tools: every })._registeredTools;
  assert.ok(listed.skills, 'skills is listed by default');
  assert.match(listed.skills.description, /skills/i);
  assert.match(listed.skills.description, /GTM JOB SKILLS/);
  assert.match(listed.skills.description, /topic/);
});

test('every tool the instructions, the description and the System skills name is listed by default', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { readdirSync, statSync, readFileSync } = await import('node:fs');
  const { createServer, SERVER_INSTRUCTIONS, SERVER_DESCRIPTION } = await import('../src/server.js');
  const every = new Set(Object.keys(createServer({ toolset: 'all' })._registeredTools));
  const listed = new Set(Object.keys(createServer({ tools: every })._registeredTools));
  const texts = [['server instructions', SERVER_INSTRUCTIONS], ['server description', SERVER_DESCRIPTION]];
  // Hidden skills are not served, so what they name is not part of the surface (GET-1489).
  const { HIDDEN_SYSTEM_SKILLS } = await import('../../api/src/lib/systemSkills.mjs');
  const walk = (dir) => { for (const f of readdirSync(dir)) { if (HIDDEN_SYSTEM_SKILLS.has(f)) continue; const p = join(dir, f); if (statSync(p).isDirectory()) walk(p); else if (f.endsWith('.md')) texts.push([p, readFileSync(p, 'utf8')]); } };
  walk(join(here, '..', '..', 'api', 'src', 'systemSkills'));
  assert.ok(texts.length > 20, 'the System skills were read');
  const missing = [];
  // An old name still answers, but an agent that is never shown it may never call it (GET-1712).
  const { OLD_TOOL_NAMES } = await import('../src/toolHints.js');
  for (const [src, text] of texts) for (const name of [...every, ...Object.keys(OLD_TOOL_NAMES)]) {
    // A call: `name { ... }`, "call name", or the name in backticks.
    if (new RegExp(`(\\b${name}\\s*\\{|\\bcall ${name}\\b|\`${name}\`)`).test(text) && !listed.has(name)) missing.push(`${name} (${src.split('/').slice(-2).join('/')})`);
  }
  assert.deepEqual(missing, []);
});

// GET-1668: the header comment in server.js is the map people and coding agents read first. It listed
// `enrich` for weeks after the tool was gone. Each group is one line, `name (what it is for)`, separated
// by " · "; this reads it back and holds it to what is actually registered.
test('the header catalog in server.js names exactly the registered tools', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const src = await readFile(join(here, '..', 'src', 'server.js'), 'utf8');
  const header = src.slice(0, src.indexOf('*/'));
  const groups = {};
  for (const m of header.matchAll(/^ \*   ([A-Z]+) {2,}(.+)$/gm)) {
    groups[m[1]] = m[2].split(' · ').map((item) => {
      const name = item.replace(/\([^)]*\)/g, '').trim();
      assert.match(name, /^[a-z_]+$/, `"${item}" in the ${m[1]} line is not a tool name`);
      return name;
    });
  }
  assert.ok(groups.ALL && groups.IDENTITY, 'the catalog keeps its one-line-per-group shape');
  const keep = (names) => [...names].sort();
  const listedInHeader = keep(Object.entries(groups).filter(([g]) => g !== 'ALL').flatMap(([, n]) => n));
  const { createServer } = await import('../src/server.js');
  const every = Object.keys(createServer({ toolset: 'all' })._registeredTools);
  const listed = Object.keys(createServer({ tools: new Set(every) })._registeredTools);
  assert.deepEqual(listedInHeader, [...listed].sort(), 'the default-list groups match tools/list');
  assert.deepEqual(keep(groups.ALL), every.filter((t) => !listed.includes(t)).sort(), 'the ALL line matches what toolset=all adds');
});
