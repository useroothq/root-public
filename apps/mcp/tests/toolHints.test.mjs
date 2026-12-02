// Clients ask before a write only if the tool says it writes, and a read-only grant shouldn't be
// offered tools the API will refuse (GET-1061).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TOOL_HINTS, toolHints, allowedTools, skillCommands, wantsPrompts, wantsToolList, withCurrentToolNames } from '../src/toolHints.js';
import { TOOL_RULES, toolsFor } from '../../../packages/core/src/policy/actions.mjs';

test('an unknown tool is assumed to write', () => {
  assert.deepEqual(toolHints('something_new'), { readOnlyHint: false });
});

test('reads say so, and writes never claim to be reads', () => {
  assert.equal(toolHints('context').readOnlyHint, true);
  for (const [name, rules] of Object.entries(TOOL_RULES)) {
    if (rules.use && rules.use !== 'viewer' && TOOL_HINTS[name]) assert.equal(TOOL_HINTS[name].readOnlyHint, false, name);
  }
});

test('tools that overwrite team state are marked destructive', () => {
  assert.equal(toolHints('set_icp').destructiveHint, true);
  assert.equal(toolHints('record').destructiveHint, false);
});

test('every tool has a role rule, and every rule a tool', () => {
  // Rules the in-app agent still needs, with no MCP tool of their own (GET-1498). `pages` is what
  // present_document and present_brief check (GET-1494).
  const appOnly = ['write_brain', 'pages'];
  assert.deepEqual(Object.keys(TOOL_HINTS).sort(), Object.keys(TOOL_RULES).filter((t) => !appOnly.includes(t)).sort());
});

test('every tool the server can register has a role rule', async () => {
  const { readFileSync } = await import('node:fs');
  const src = readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('const PLUGIN_TOOLS = new Set(['), src.indexOf(']);', src.indexOf('const PLUGIN_TOOLS = new Set([')));
  const names = [...block.replace(/\/\/.*$/gm, '').matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
  assert.ok(names.length > 15, 'parsed the list');
  for (const name of names) assert.ok(TOOL_RULES[name], `${name} has no rule`);
});

test('every tool createServer registers has a rule, from the real list', async () => {
  process.env.ROOT_API_KEY ??= 'k';
  const { createServer } = await import('../src/server.js');
  const registered = Object.keys(createServer({ toolset: 'all' })._registeredTools);
  assert.ok(registered.length > 20, 'read the real list');
  for (const name of registered) assert.ok(TOOL_RULES[name], `${name} has no rule, so it would vanish for everyone`);
  // Rules kept with no MCP tool of their own: `write_brain` and `score` are the in-app agent's
  // (GET-1498), and `dashboards` keeps its permissions while Artifacts is hidden (GET-1489), so the
  // tool comes back intact; it is simply not registered today.
  // The names folded or renamed in GET-1712 keep their rows: old callers land on their new tool, and
  // set_icp.use and rules.write still guard the API's own actions. `pages` is the rule the in-app
  // agent's present_document and present_brief check (GET-1494).
  const noTool = new Set(['write_brain', 'dashboards', 'pages', 'get_account', 'deals', 'pulse', 'set_icp', 'rules', 'reports', 'workflows']);
  for (const name of Object.keys(TOOL_RULES)) if (!noTool.has(name)) assert.ok(registered.includes(name), `${name} has a rule and no tool`);
});

test('an old tool name reaches a tool with a rule (GET-1131)', async () => {
  const { OLD_TOOL_NAMES } = await import('../src/toolHints.js');
  for (const [old, now] of Object.entries(OLD_TOOL_NAMES)) {
    assert.ok(TOOL_RULES[now], now);
    assert.equal(withCurrentToolNames({ method: 'tools/call', params: { name: old, arguments: {} } }).params.name, now);
  }
});

test('a tool anyone may use only to read is marked a read', () => {
  for (const [name, rules] of Object.entries(TOOL_RULES)) {
    if (rules.use === 'viewer') assert.equal(TOOL_HINTS[name].readOnlyHint, true, name);
  }
});

test('the list is what whoami says, and a failed check hides nothing', async () => {
  const tools = await allowedTools(async () => ({ you: { tools: ['whoami', 'find'] } }));
  assert.deepEqual([...tools], ['whoami', 'find']);
  assert.equal(await allowedTools(async () => ({ you: { capability: 'read_only' } })), null);
  assert.equal(await allowedTools(async () => { throw new Error('down'); }), null);
});

test('a slow check hides nothing and holds nothing up', async () => {
  const never = () => new Promise(() => {});
  assert.equal(await allowedTools(never, { timeoutMs: 5 }), null);
});

test('a member is not offered set_icp, a viewer no write-only tool', async () => {
  const principal = (role) => ({ kind: 'person', role, capability: 'read_write' });
  assert.ok(!toolsFor(principal('member')).includes('set_icp'));
  assert.ok(!toolsFor(principal('viewer')).includes('record'));
});

test('score writes, so it is not marked a read', () => {
  assert.equal(toolHints('score').readOnlyHint, false);
});

test('only a tools/list request needs the check', () => {
  assert.equal(wantsToolList({ method: 'tools/list' }), true);
  assert.equal(wantsToolList([{ method: 'initialize' }, { method: 'tools/list' }]), true);
  assert.equal(wantsToolList({ method: 'tools/call' }), false);
  assert.equal(wantsToolList(undefined), false);
});

test('a member is offered no operator tools, an admin all of them, and one table says so (GET-1121)', () => {
  const principal = (role) => ({ kind: 'person', role, capability: 'read_write' });
  const member = toolsFor(principal('member')), admin = toolsFor(principal('admin'));
  for (const t of ['set_icp', 'webhooks', 'assign']) {
    assert.ok(!member.includes(t), t);
    assert.ok(admin.includes(t), t);
  }
  // my_desk took the assignment log in (GET-1498). Everyone still gets the tool, because everyone has a
  // desk to read; /v2/changes refuses the log and the rollback to anyone who is not an operator.
  assert.ok(member.includes('my_desk') && member.includes('context') && toolsFor(principal('viewer')).includes('my_desk'));
});

test('skills become slash commands, one name each, and never take start', () => {
  assert.deepEqual(skillCommands([{ id: '1', title: 'Call prep' }, { id: '2', title: 'Call Prep!' }, { id: '3', title: 'Start' }, { id: '4', title: '***' }]).map((c) => c.name), ['call-prep', 'call-prep-2', 'start-2']);
  assert.equal(wantsPrompts({ method: 'prompts/list' }), true);
  assert.equal(wantsPrompts({ method: 'prompts/get' }), true);
  assert.equal(wantsPrompts({ method: 'tools/call' }), false);
});

test('an old tool name reaches the renamed tool (GET-1131)', () => {
  const call = (name, args) => ({ method: 'tools/call', params: { name, arguments: args } });
  assert.equal(withCurrentToolNames(call('get_context', { focus: 'a' })).params.name, 'context');
  assert.equal(withCurrentToolNames(call('query', {})).params.name, 'activity');
  // attention and priorities fold into inbox as an action, so an old call keeps its own read (GET-1498).
  assert.deepEqual(withCurrentToolNames([call('attention', {})])[0].params, { name: 'inbox', arguments: { action: 'attention' } });
  assert.deepEqual(withCurrentToolNames(call('priorities', { limit: 5 })).params, { name: 'inbox', arguments: { limit: 5, action: 'attention' } });
  assert.equal(withCurrentToolNames(call('find', {})).params.name, 'find');
  assert.deepEqual(withCurrentToolNames({ method: 'tools/list' }), { method: 'tools/list' });
});

// Artifacts is hidden and `dashboards` is off the MCP surface for now (GET-1489). The API side is
// unchanged, so this checks what still has to hold: every role is still allowed the tool and keeps
// its write rule, and the server simply does not register it. Flip it back with the tool.
test('artifacts keep their API permissions while the tool is off the surface', async () => {
  const {createServer} = await import('../src/server.js');
  const {can} = await import('../../../packages/core/src/policy/actions.mjs');
  for (const role of ['viewer','member','admin']) {
    const principal={kind:'user',role};
    const tools=await allowedTools(async()=>({you:{tools:toolsFor(principal)}}));
    assert.ok(tools.has('dashboards'),role);
    assert.equal(createServer({tools,toolset:'all'})._registeredTools.dashboards,undefined,role);
    assert.equal(can(principal,'dashboards.write'),role!=='viewer');
  }
  assert.equal(toolHints('dashboards').readOnlyHint,false);
});

// GET-1299: the Insights board retired into Pulse tags; an old insights call still answers.
test('an old insights call reaches the Pulse in search, its kind as a tag', () => {
  const call = (name, args) => ({ method: 'tools/call', params: { name, arguments: args } });
  assert.deepEqual(withCurrentToolNames(call('insights', { lane: 'sales', subtype: 'objection', focus: 'acme.com' })).params,
    { name: 'search', arguments: { tag: 'objection', focus: 'acme.com', pulse: true } });
  assert.deepEqual(withCurrentToolNames(call('get_insights', { subtype: 'feature' })).params, { name: 'search', arguments: { tag: 'feature_ask', pulse: true } });
});

// GET-1712: the listing was cut to the everyday set. Every old name either works through a rename, with
// its arguments moved to the new tool's shape, or gets a pointer to what does the job now.
test('the folded names move their arguments to the tool they folded into (GET-1712)', () => {
  const call = (name, args) => ({ method: 'tools/call', params: { name, arguments: args } });
  const moved = (name, args) => withCurrentToolNames(call(name, args)).params;
  assert.deepEqual(moved('get_account', { id: 'a@x.example', intent: 'call_prep' }), { name: 'context', arguments: { focus: 'a@x.example', intent: 'full_record' } });
  assert.deepEqual(moved('deals', { account: 'x.example', within_days: 60 }), { name: 'find', arguments: { kind: 'outlook', within_days: 60, filters: { account: 'x.example' } } });
  assert.deepEqual(moved('deals', { limit: 5 }), { name: 'find', arguments: { kind: 'outlook', limit: 5 } });
  assert.deepEqual(moved('pulse', { topic: 'Pricing' }), { name: 'search', arguments: { topic: 'Pricing', pulse: true } });
  assert.deepEqual(moved('set_icp', { body_md: '# ICP' }), { name: 'brain', arguments: { body_md: '# ICP', action: 'set_icp' } });
  assert.deepEqual(moved('rules', { action: 'add', statement: 'S' }), { name: 'brain', arguments: { statement: 'S', action: 'rules', rule_action: 'add' } });
  assert.deepEqual(moved('reports', { kind: 'revenue' }), { name: 'metrics', arguments: { kind: 'revenue' } });
});

test('a rename never lands on a retired name, and no renamed name is in the retired list', async () => {
  const { OLD_TOOL_NAMES } = await import('../src/toolHints.js');
  const { RETIRED_TOOLS, UNLISTED_TOOLS } = await import('../src/upgradePath.js');
  for (const [old, now] of Object.entries(OLD_TOOL_NAMES)) {
    assert.ok(!(old in RETIRED_TOOLS), old);
    // A target off the default list is one toolset=all still serves, never a removed tool.
    if (now in RETIRED_TOOLS) assert.ok(UNLISTED_TOOLS.has(now), `${old} → ${now}`);
  }
});
