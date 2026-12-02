// A workflow call on the runner (GET-1375): it may ask for a stronger model than the runner's own, and
// one fed by a memory step looks things up with Root's read-only MCP tools, signed in with the
// runner's key. Nothing else changes for an ordinary call.
//
// Run: node --test apps/cli/tests/workflowCalls.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync } from "node:fs";
import { commandFor, mcpConfigJson, READ_TOOLS, TOOL_CALL_TIMEOUT_MS } from "../src/backfill.js";
import { runRunner, callModel, writeMcpConfig } from "../src/runner.js";

const MODELS = { claude: { model: "claude-haiku-5-5", effort: "low" }, codex: { model: "gpt-6.1-sol", effort: "low" } };
const SONNET = { claude: { model: "claude-sonnet-5", effort: "medium" }, codex: { model: "gpt-6.1-sol", effort: "medium" } };
const MCP = { url: "https://mcp.example/mcp?toolset=read", key: "pk_test", tools: ["search", "deals"], configPath: "/tmp/x/mcp.json" };
const CALL = { system: "s", messages: [{ role: "user", content: "hi" }] };

test("an ordinary call keeps no tools and no MCP servers", () => {
  const { args, env } = commandFor("claude", MODELS.claude, CALL, { mcp: MCP });
  assert.equal(args[args.indexOf("--mcp-config") + 1], '{"mcpServers":{}}');
  assert.ok(!args.includes("--allowedTools"));
  assert.equal(env, undefined);
});

test("a lookup call on claude gets the read-only Root server and only its read tools", () => {
  const { args, timeoutMs } = commandFor("claude", SONNET.claude, { ...CALL, tools: "revgraph_read" }, { mcp: MCP });
  assert.equal(args[args.indexOf("--model") + 1], "claude-sonnet-5");
  assert.equal(args[args.indexOf("--effort") + 1], "medium");
  assert.equal(args[args.indexOf("--tools") + 1], "", "no built-in tools: no shell, no files");
  assert.ok(args.includes("--strict-mcp-config"));
  assert.equal(args[args.indexOf("--mcp-config") + 1], MCP.configPath, "the key sits in a file, not on the command line");
  assert.equal(args[args.indexOf("--allowedTools") + 1], "mcp__revgraph__search,mcp__revgraph__deals");
  assert.ok(!args.join(" ").includes("pk_test"));
  assert.equal(timeoutMs, TOOL_CALL_TIMEOUT_MS);
});

test("a lookup call on codex reaches the server by URL with the key in its environment", () => {
  const { args, env } = commandFor("codex", SONNET.codex, { ...CALL, tools: "revgraph_read" }, { mcp: MCP });
  assert.ok(args.includes(`mcp_servers.revgraph.url=${JSON.stringify(MCP.url)}`));
  assert.ok(args.includes('mcp_servers.revgraph.bearer_token_env_var="ROOT_REVGRAPH_KEY"'));
  assert.ok(!args.includes("mcp_servers={}"));
  assert.ok(args.includes('model_reasoning_effort="medium"'));
  assert.deepEqual(env, { ROOT_REVGRAPH_KEY: "pk_test" });
  assert.ok(!args.join(" ").includes("pk_test"));
});

test("a lookup call without the server's address stays tool-less", () => {
  const { args } = commandFor("claude", MODELS.claude, { ...CALL, tools: "revgraph_read" }, { mcp: null });
  assert.equal(args[args.indexOf("--mcp-config") + 1], '{"mcpServers":{}}');
});

test("the model a call asks for wins over the runner's own", () => {
  assert.deepEqual(callModel("claude", { models: SONNET }, MODELS), SONNET.claude);
  assert.deepEqual(callModel("codex", {}, MODELS), MODELS.codex);
});

test("the MCP config file holds the key, readable only by this user, and goes after", () => {
  const f = writeMcpConfig({ url: MCP.url, key: "pk_test" });
  assert.deepEqual(JSON.parse(readFileSync(f.path, "utf8")), JSON.parse(mcpConfigJson({ url: MCP.url, key: "pk_test" })));
  assert.equal(statSync(f.path).mode & 0o077, 0);
  f.remove();
  assert.equal(existsSync(f.path), false);
  assert.deepEqual(READ_TOOLS.includes("record"), false);
});

test("the runner answers a workflow call on the model it asked for, with the tools, and cleans up", async () => {
  const answers = [], ran = [], removed = [];
  let i = 0, n = 0;
  const pages = [{ calls: [{ id: "w1", ...CALL, models: SONNET, tools: "revgraph_read" }], models: MODELS, mcp: { url: MCP.url, tools: READ_TOOLS }, reading: null }];
  await runRunner({
    agent: "claude", host: "mac", key: "pk_test", log: () => {}, sleep: async () => {}, stop: () => ++n > 2,
    api: { poll: async () => pages[i++] ?? { calls: [], models: MODELS }, answer: async (id, body) => { answers.push({ id, ...body }); } },
    mcpFiles: () => ({ path: "/tmp/fake/mcp.json", remove: () => removed.push(1) }),
    run: async (cmd) => { ran.push(cmd); return JSON.stringify({ result: "{}", usage: {} }); },
  });
  assert.equal(answers[0].model, "claude-sonnet-5");
  assert.equal(ran[0].args[ran[0].args.indexOf("--mcp-config") + 1], "/tmp/fake/mcp.json");
  assert.ok(ran[0].args.includes("--allowedTools"));
  assert.equal(removed.length, 1);
});
