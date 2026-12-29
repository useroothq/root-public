// `root runner` (GET-1293): the loop that answers on your own plan, and its start-at-login files.
//
// Run: node --test apps/cli/tests/runner.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { troubleOf, resetAt } from "../src/backfill.js";
import { runRunner, pauseLine, RECHECK_MS, WAIT_MS, readingLine, launchdPlist, systemdUnit, servicePath, servicePaths, IDLE_MS, LIMITED_POLL_MS } from "../src/runner.js";

const MODELS = { claude: { model: "claude-haiku-5-5", effort: "low" }, codex: { model: "gpt-6.1-sol", effort: "low" } };
const claudeOut = (text) => JSON.stringify({ result: text, usage: { input_tokens: 10, output_tokens: 2 } });

/** A fake server: hands out `pages` in order, then idles; records answers and polls. */
function fakeApi(pages) {
  const polls = [], answers = [];
  let i = 0;
  return {
    polls, answers,
    api: {
      poll: async (body) => { polls.push(body); return pages[i++] ?? { calls: [], models: MODELS, reading: null }; },
      answer: async (id, body) => { answers.push({ id, ...body }); return { taken: true }; },
    },
  };
}

test("answers each call on the plan and reports it", async () => {
  const { api, answers, polls } = fakeApi([{ calls: [{ id: "c1", system: "s", messages: [{ role: "user", content: "hi" }] }], models: MODELS, reading: { live: true } }]);
  const slept = [];
  let n = 0;
  await runRunner({ api, agent: "claude", host: "mac", run: async () => claudeOut("ok"), sleep: async (ms) => { slept.push(ms); },
    log: () => {}, stop: () => ++n > 3 });
  assert.deepEqual(answers[0], { id: "c1", answer: "ok", model: "claude-haiku-5-5", usage: { input_tokens: 10, output_tokens: 2 } });
  assert.equal(polls[0].host, "mac");
  assert.equal(polls.at(-1).answered, 1);
  assert.ok(slept.includes(IDLE_MS), "idles between polls when nothing is going");
});

test("a plan limit drops the call, stops taking more, and keeps polling", async () => {
  const { api, answers, polls } = fakeApi([{ calls: [{ id: "c1", messages: [] }], models: MODELS, reading: { live: true } }]);
  const slept = [];
  let n = 0, t = 1_000_000;
  const logs = [];
  await runRunner({ api, agent: "claude", host: "mac", now: () => t,
    run: async () => { throw new Error("Claude AI usage limit reached"); },
    sleep: async (ms) => { slept.push(ms); }, log: (l) => logs.push(l), stop: () => ++n > 3 });
  assert.equal(answers.length, 0, "no error posted: the call comes back after its lease");
  assert.ok(polls[1].limited_until, "the next poll says when the limit lifts");
  assert.ok(slept.includes(LIMITED_POLL_MS));
  assert.match(logs.join("\n"), /hit its limit/);
});

// GET-1303: a sign-out or an outage is not the call's fault either.
test("signed out: nothing is marked failed, the person is told what to run, and it looks again in 5 minutes", async () => {
  const { api, answers, polls } = fakeApi([{ calls: [{ id: "c1", messages: [] }, { id: "c2", messages: [] }], models: MODELS, reading: { live: true } }]);
  let n = 0, t = 1_000_000;
  const logs = [];
  await runRunner({ api, agent: "claude", host: "mac", now: () => t,
    run: async () => { throw new Error('{"is_error":true,"result":"Invalid API key · Please run /login"}'); },
    sleep: async () => {}, log: (l) => logs.push(l), stop: () => ++n > 2 });
  assert.equal(answers.length, 0);
  assert.equal(logs.filter((l) => /signed out of Claude/.test(l)).length, 1, "said once for both calls");
  assert.equal(polls[1].limit_reason, "signed_out");
  assert.equal(Date.parse(polls[1].limited_until), t + RECHECK_MS);
});

test("a limit waits until the reset its message names", async () => {
  const { api, polls } = fakeApi([{ calls: [{ id: "c1", messages: [] }], models: MODELS, reading: null }]);
  let n = 0;
  const t = Date.parse("2026-11-13T10:00:00");
  await runRunner({ api, agent: "codex", host: "box", now: () => t,
    run: async () => { throw new Error("You've hit your usage limit. Try again in 2 hours 5 minutes."); },
    sleep: async () => {}, log: () => {}, stop: () => ++n > 2 });
  assert.equal(polls[1].limit_reason, "limit");
  assert.equal(Date.parse(polls[1].limited_until), t + (125 + 1) * 60_000);
});

test("what each kind of trouble is", () => {
  assert.equal(troubleOf("Claude AI usage limit reached|1900000000"), "limit");
  assert.equal(troubleOf("5-hour limit reached ∙ resets 3pm"), "limit");
  assert.equal(troubleOf("Invalid API key · Please run /login"), "signed_out");
  assert.equal(troubleOf("Not logged in. Run codex login"), "signed_out");
  assert.equal(troubleOf("API Error: 529 Overloaded"), "outage");
  assert.equal(troubleOf("Unexpected token in JSON"), null);
});

test("the reset time, from each way it is written", () => {
  const now = Date.parse("2026-11-13T10:00:00");
  const at = (h, m = 0, dayOffset = 0) => { const d = new Date(now); d.setDate(d.getDate() + dayOffset); d.setHours(h, m, 0, 0); return d.getTime() + 60_000; };
  assert.equal(resetAt("usage limit reached|1900000000", now), Math.min(1900000000 * 1000 + 60_000, now + 7 * 86_400_000));
  assert.equal(resetAt("limit reached ∙ resets 3pm", now), at(15));
  assert.equal(resetAt("limit reached · resets 3:30pm (Europe/Berlin)", now), at(15, 30));
  assert.equal(resetAt("limit reached ∙ resets 9am", now), at(9, 0, 1), "a time already past is tomorrow's");
  assert.equal(resetAt("try again in 45 minutes", now), now + 46 * 60_000);
  assert.equal(resetAt("usage limit. try again at 3:04 PM", now), at(15, 4));
  assert.equal(resetAt("usage limit reached", now), null);
});

test("the pause lines say why and when", () => {
  const now = Date.parse("2026-11-13T10:00:00");
  assert.match(pauseLine("claude", "limit", now + 3_600_000, now), /Claude plan hit its limit\. Reading carries on at/);
  assert.match(pauseLine("codex", "signed_out", now, now), /`codex login`/);
  assert.match(pauseLine("claude", "outage", now + RECHECK_MS, now), /isn't answering/);
});

test("an unreachable server is waited out, not fatal", async () => {
  let n = 0;
  const logs = [];
  await runRunner({ agent: "claude", host: "mac", run: async () => "", sleep: async () => {}, log: (l) => logs.push(l), stop: () => ++n > 3,
    api: { poll: async () => { throw new Error("fetch failed"); }, answer: async () => {} } });
  assert.equal(logs.filter((l) => /Waiting on Root/.test(l)).length, 1, "said once, not every retry");
});

test("a call that keeps failing posts its error", async () => {
  const { api, answers } = fakeApi([{ calls: [{ id: "c1", messages: [] }], models: MODELS, reading: null }]);
  let n = 0;
  await runRunner({ api, agent: "claude", host: "mac", run: async () => { throw new Error("bad output"); }, sleep: async () => {}, log: () => {}, stop: () => ++n > 2 });
  assert.equal(answers[0].error, "bad output");
});

test("with no history read yet, the runner starts that read itself, once, and retries when it can't (GET-1307)", async () => {
  const { api } = fakeApi([{ calls: [], models: MODELS, needs_backfill: true }, { calls: [], models: MODELS, needs_backfill: true }]);
  const asked = [];
  api.startBackfill = async (body) => { asked.push(body); };
  const logs = [];
  let n = 0;
  await runRunner({ api, agent: "claude", host: "mac", run: async () => "", sleep: async () => {}, log: (l) => logs.push(l), stop: () => ++n > 3 });
  // No backfill_days from the server: no days sent, the server uses the plan's window (GET-1796).
  assert.deepEqual(asked, [{ confirm: "yes" }]);
  assert.match(logs.join("\n"), /Reading your history/);
});

test("the history read goes as far back as the workspace's plan (GET-1796)", async () => {
  const { api } = fakeApi([{ calls: [], models: MODELS, needs_backfill: true, backfill_days: 90 }]);
  const asked = [];
  api.startBackfill = async (body) => { asked.push(body); };
  const logs = [];
  let n = 0;
  await runRunner({ api, agent: "claude", host: "mac", run: async () => "", sleep: async () => {}, log: (l) => logs.push(l), stop: () => ++n > 2 });
  assert.deepEqual(asked, [{ days: 90, confirm: "yes" }]);
  assert.match(logs.join("\n"), /last 90 days/);
});

test("an idle runner asks the server to hold its poll open, and asks again at once when it was held", async () => {
  let t = 0;
  const polls = [];
  const slept = [];
  let n = 0;
  await runRunner({ agent: "claude", host: "mac", now: () => t, run: async () => "", log: () => {}, sleep: async (ms) => { slept.push(ms); t += ms; },
    api: { poll: async (b) => { polls.push(b); t += 45_000; return { calls: [], models: MODELS, reading: null }; }, answer: async () => {} },
    stop: () => ++n > 3 });
  assert.equal(polls[0].wait_ms, WAIT_MS);
  assert.deepEqual(slept, [], "a held poll is followed by the next one straight away");
});
test("the reading line", () => {
  assert.equal(readingLine(null), null);
  assert.equal(readingLine({ live: true, total: 12, done: 3 }), "Reading what's new: 3 of 12.");
  assert.equal(readingLine({ live: false }), "Reading your history.");
});

test("the launchd agent runs the runner with the agent and workspace, and escapes paths", () => {
  const p = launchdPlist({ npx: "/opt/homebrew/bin/npx", agent: "claude", workspace: "ws-1", path: "/a:/b", log: "/Users/x/Library/Logs/r&n.log" });
  // A workspace's runner has its own service (GET-1896); a machine-wide one keeps the first label.
  assert.match(p, /<string>cloud\.root\.runner\.ws-1<\/string>/);
  assert.match(launchdPlist({ npx: "/x/npx", agent: "claude", path: "/x", log: "/l" }), /<string>cloud\.root\.runner<\/string>/);
  assert.match(p, /<string>runner<\/string>\s*<string>--agent<\/string>\s*<string>claude<\/string>\s*<string>--workspace<\/string>\s*<string>ws-1<\/string>/);
  assert.match(p, /r&amp;n\.log/);
  assert.match(p, /<key>KeepAlive<\/key><true\/>/);
  // New installs run the renamed package (GET-1483); the label stays, so an old install is replaced in place.
  assert.match(p, /<string>@useroothq\/cli@latest<\/string>/);
  assert.doesNotMatch(p, /@root\/cli/);
});

test("the systemd unit restarts and runs codex when asked", () => {
  const u = systemdUnit({ npx: "/usr/bin/npx", agent: "codex", path: "/usr/bin" });
  assert.match(u, /ExecStart=\/usr\/bin\/npx -y @useroothq\/cli@latest runner --agent codex/);
  assert.match(u, /Restart=always/);
  assert.match(u, /ChatGPT/);
});

test("the service PATH finds node, npx and the agent first", () => {
  assert.equal(servicePath(["/Users/x/.nvm/bin/npx", "/Users/x/.nvm/bin/node", "/Users/x/.local/bin/claude", null]).split(":").slice(0, 2).join(":"),
    "/Users/x/.nvm/bin:/Users/x/.local/bin");
});

test("service files live where each OS looks", () => {
  assert.equal(servicePaths("darwin", "/Users/x").file, "/Users/x/Library/LaunchAgents/cloud.root.runner.plist");
  assert.equal(servicePaths("linux", "/home/x").file, "/home/x/.config/systemd/user/root-runner.service");
  assert.equal(servicePaths("win32", "C:/x"), null);
});

// GET-1308: one machine is one runner, whatever network it is on.
import { machineName } from "../src/runner.js";
test("a machine's name: the saved one, else the Mac's own name, else the hostname without its network suffix", () => {
  assert.equal(machineName({ saved: "Studio" }), "Studio");
  assert.equal(machineName({ os: "darwin", run: () => ({ status: 0, stdout: "Bennet's MacBook Air\n" }) }), "Bennet's MacBook Air");
  assert.equal(machineName({ os: "darwin", run: () => ({ status: 1, stdout: "" }), host: () => "Mac.lan" }), "Mac");
  assert.equal(machineName({ os: "linux", host: () => "box.localdomain" }), "box");
});

// GET-1310: reading on your own API key instead of your plan.
import { callEnv } from "../src/backfill.js";
test("on a plan no API key reaches the CLI; with a key, only that key, for that agent", () => {
  const env = { PATH: "/bin", ANTHROPIC_API_KEY: "stray", OPENAI_API_KEY: "stray2", ANTHROPIC_AUTH_TOKEN: "t" };
  const plan = callEnv({ agent: "claude" }, env);
  assert.equal(plan.ANTHROPIC_API_KEY, undefined);
  assert.equal(plan.OPENAI_API_KEY, undefined);
  const claude = callEnv({ agent: "claude", apiKey: "sk-ant-mine" }, env);
  assert.equal(claude.ANTHROPIC_API_KEY, "sk-ant-mine");
  assert.equal(claude.OPENAI_API_KEY, undefined, "never another provider's key");
  assert.equal(claude.ANTHROPIC_AUTH_TOKEN, undefined);
  const codex = callEnv({ agent: "codex", apiKey: "sk-mine" }, env);
  assert.equal(codex.CODEX_API_KEY, "sk-mine");
  assert.equal(codex.ANTHROPIC_API_KEY, undefined);
});

test("a key runner says so when it checks in, and its service runs with --api-key", async () => {
  const { api, polls } = fakeApi([]);
  let n = 0;
  await runRunner({ api, agent: "claude", host: "mac", auth: "api_key", run: async () => "", sleep: async () => {}, log: () => {}, stop: () => ++n > 1 });
  assert.equal(polls[0].auth, "api_key");
  assert.match(launchdPlist({ npx: "/x/npx", agent: "claude", apiKey: true, path: "/x", log: "/l" }), /<string>--api-key<\/string>/);
  assert.match(systemdUnit({ npx: "/x/npx", agent: "codex", apiKey: true, path: "/x" }), /runner --agent codex --api-key/);
  assert.doesNotMatch(launchdPlist({ npx: "/x/npx", agent: "claude", path: "/x", log: "/l" }), /--api-key/);
});

test("runner install keeps --agent and --workspace (GET-1345)", async () => {
  const { Command } = await import("commander");
  const { withParentOpts } = await import("../src/runner.js");
  let got = null;
  const program = new Command();
  const runner = program.command("runner").option("--agent <a>").option("--workspace <id>").option("--api-key").action(() => {});
  runner.command("install").option("--agent <a>").option("--workspace <id>").option("--api-key")
    .action((own, cmd) => { got = withParentOpts(cmd, own); });
  program.parse(["node", "root", "runner", "install", "--agent", "codex", "--workspace", "ws-1"]);
  assert.equal(got.agent, "codex");
  assert.equal(got.workspace, "ws-1");
});

// GET-1353: faster history reads.
import { keepAwake, hasWork, workersFrom, WORKERS, SLEPT_MS } from "../src/runner.js";

test("six calls at once by default, 1 to 8 when set", () => {
  assert.equal(WORKERS, workersFrom(process.env.ROOT_RUNNER_WORKERS));
  assert.equal(workersFrom(undefined), 6);
  assert.equal(workersFrom("2"), 2);
  assert.equal(workersFrom("40"), 8, "the server hands out at most 8 a poll");
  assert.equal(workersFrom("zero"), 6);
});

test("a Mac is kept awake while there is reading, and let go after five idle minutes", () => {
  const spawned = [], logs = [];
  let t = 0, killed = 0;
  const awake = keepAwake({ os: "darwin", pid: 42, now: () => t, log: (l) => logs.push(l),
    spawn: (cmd, args) => { spawned.push([cmd, ...args]); return { kill: () => { killed++; }, on() {}, unref() {} }; } });
  awake.touch(); awake.touch();
  assert.deepEqual(spawned, [["/usr/bin/caffeinate", "-i", "-w", "42"]], "one hold, idle sleep only, gone when the runner exits");
  t = 4 * 60_000; awake.tick();
  assert.equal(killed, 0);
  t = 6 * 60_000; awake.tick();
  assert.equal(killed, 1);
  assert.equal(awake.holding, false);
  assert.equal(logs.length, 2);
});

test("not a Mac: nothing is held", () => {
  const spawned = [];
  const awake = keepAwake({ os: "linux", spawn: () => { spawned.push(1); return {}; } });
  awake.touch();
  assert.equal(spawned.length, 0);
});

test("work is calls in hand or a history read under way, not a live read", () => {
  assert.equal(hasWork({ calls: [{ id: "c" }] }), true);
  assert.equal(hasWork({ calls: [], reading: { live: false, done: 3, total: 14 } }), true);
  assert.equal(hasWork({ calls: [], reading: { live: true } }), false);
  assert.equal(hasWork({ calls: [], reading: { live: false, finished: true } }), false);
  assert.equal(hasWork({ calls: [], reading: null }), false);
});

test("a call that failed across a sleep is dropped, not failed, so the meeting is read again", async () => {
  const { api, answers } = fakeApi([{ calls: [{ id: "c1", messages: [] }], models: MODELS, reading: { live: false } }]);
  let n = 0, wall = 1_000_000, mono = 0;
  const logs = [];
  await runRunner({ api, agent: "claude", host: "mac", now: () => wall, clock: () => mono,
    // The CLI's timer fires after the Mac wakes: an hour on the wall clock, five minutes awake.
    run: async () => { wall += 3_600_000; mono += 300_000; throw new Error("timed out"); },
    sleep: async () => {}, log: (l) => logs.push(l), stop: () => ++n > 2 });
  assert.equal(answers.length, 0, "no error posted: its lease runs out and it comes back");
  assert.match(logs.join("\n"), /slept during a call/);
});

test("a real model error while awake still fails the call", async () => {
  const { api, answers } = fakeApi([{ calls: [{ id: "c1", messages: [] }], models: MODELS, reading: { live: false } }]);
  let n = 0, wall = 1_000_000, mono = 0;
  await runRunner({ api, agent: "claude", host: "mac", now: () => wall, clock: () => mono,
    run: async () => { wall += 1000; mono += 1000; throw new Error("bad output"); },
    sleep: async () => {}, log: () => {}, stop: () => ++n > 2 });
  assert.equal(answers.length, 1);
  assert.equal(answers[0].error, "bad output");
  assert.ok(SLEPT_MS >= 60_000);
});

test("the runner holds the Mac awake during a history read and lets go when it stops", async () => {
  const { api } = fakeApi([{ calls: [{ id: "c1", messages: [] }], models: MODELS, reading: { live: false, done: 1, total: 4 } }]);
  let n = 0, touched = 0, released = 0;
  await runRunner({ api, agent: "claude", host: "mac", run: async () => claudeOut("ok"), sleep: async () => {}, log: () => {},
    awake: { touch: () => { touched++; }, tick: () => {}, release: () => { released++; } }, stop: () => ++n > 2 });
  assert.ok(touched >= 1);
  assert.equal(released, 1);
});

// GET-1356: reading turned off, or the runner removed, in the app.
test("reading off: nothing is answered, it says so once, and says so again when it's back on", async () => {
  const off = { calls: [], reading: null, reading_off: true };
  const { api } = fakeApi([off, off, { calls: [], models: MODELS, reading: null }]);
  const logs = [];
  let n = 0;
  await runRunner({ api, agent: "claude", host: "mac", run: async () => { throw new Error("must not run"); }, sleep: async () => {}, log: (l) => logs.push(l), stop: () => ++n > 3 });
  assert.equal(logs.filter((l) => l.startsWith("Reading is off")).length, 1);
  assert.ok(logs.includes("Reading is on again."));
});

test("removed in the app: it stops, and hands over to uninstall itself", async () => {
  const { api, polls } = fakeApi([{ calls: [], reading: null, uninstall: true }]);
  let removed = 0;
  const out = await runRunner({ api, agent: "claude", host: "mac", run: async () => "", sleep: async () => {}, log: () => {}, onRemoved: async () => { removed++; }, stop: () => polls.length > 5 });
  assert.equal(removed, 1);
  assert.equal(out.removed, true);
  assert.equal(polls.length, 1);
});

test("removing itself takes the start-at-login file away before the service manager stops it", async () => {
  const { removeSelf } = await import("../src/runner.js");
  const { mkdtempSync, mkdirSync: mk, writeFileSync: wf, existsSync: ex } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join: j } = await import("node:path");
  const home = mkdtempSync(j(tmpdir(), "runner-"));
  mk(j(home, "Library", "LaunchAgents"), { recursive: true });
  const file = j(home, "Library", "LaunchAgents", "cloud.root.runner.plist");
  wf(file, "x");
  const ran = [];
  assert.equal(removeSelf({ os: "darwin", home, run: (cmd, args) => { ran.push([cmd, ...args, ex(file)]); return { status: 0 }; } }), true);
  assert.deepEqual(ran, [["launchctl", "remove", "cloud.root.runner", false]]);
  assert.equal(removeSelf({ os: "darwin", home, run: () => ({ status: 0 }) }), false);
});

// GET-1896: one machine can run a runner for Root Cloud and one for a self-host.
test("a workspace keeps its own server: --url, then ROOT_API_URL, then the workspace's, then the machine's", async () => {
  const { serverFor, withWorkspaceServer } = await import("../src/runner.js");
  const cfg = { apiUrl: "https://app.harborline.example", workspaceUrls: { cloudws: "https://api.useroothq.com" } };
  assert.equal(serverFor(cfg, { workspace: "cloudws" }), "https://api.useroothq.com");
  // A workspace from before this change follows the machine's sign-in, as it did.
  assert.equal(serverFor(cfg, { workspace: "benchws" }), "https://app.harborline.example");
  assert.equal(serverFor(cfg, { workspace: "cloudws", url: "https://other.example/" }), "https://other.example");
  assert.equal(serverFor(cfg, { workspace: "cloudws", env: "http://localhost:8080" }), "http://localhost:8080");
  assert.equal(serverFor({}, {}), "https://api.useroothq.com");
  const saved = withWorkspaceServer(cfg, "newws", "https://api.useroothq.com/");
  assert.equal(saved.apiUrl, "https://app.harborline.example", "the machine's sign-in stays where it was");
  assert.deepEqual(saved.workspaceUrls, { cloudws: "https://api.useroothq.com", newws: "https://api.useroothq.com" });
  assert.equal(withWorkspaceServer(cfg, null, "https://x.example"), cfg);
});

test("a workspace runner's service names its server and lives next to the machine-wide one", () => {
  const p = launchdPlist({ npx: "/x/npx", agent: "claude", workspace: "ws-2", url: "https://api.useroothq.com", path: "/x", log: "/l" });
  assert.match(p, /<string>--workspace<\/string>\s*<string>ws-2<\/string>\s*<string>--url<\/string>\s*<string>https:\/\/api\.useroothq\.com<\/string>/);
  assert.match(systemdUnit({ npx: "/x/npx", agent: "codex", workspace: "ws-2", url: "https://app.harborline.example", path: "/x" }), /--workspace ws-2 --url https:\/\/app\.harborline\.example/);
  assert.equal(servicePaths("darwin", "/Users/x", "ws-2").file, "/Users/x/Library/LaunchAgents/cloud.root.runner.ws-2.plist");
  assert.equal(servicePaths("darwin", "/Users/x", "ws-2").log, "/Users/x/Library/Logs/root-runner-ws-2.log");
  assert.equal(servicePaths("linux", "/home/x", "ws-2").file, "/home/x/.config/systemd/user/root-runner-ws-2.service");
});

test("installing a workspace's runner replaces a machine-wide one for that workspace and leaves another alone", async () => {
  const { installService, installedServices, uninstallService } = await import("../src/runner.js");
  const { mkdtempSync, mkdirSync: mk, writeFileSync: wf, existsSync: ex } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join: j } = await import("node:path");
  const run = (cmd, args) => (cmd === "/bin/sh" ? { status: 0, stdout: `/usr/bin/${args[1].split(" ").pop()}\n` } : { status: 0 });
  const agents = (home) => j(home, "Library", "LaunchAgents");

  // Machine-wide runner for the bench workspace on a self-host: a cloud install leaves it running.
  let home = mkdtempSync(j(tmpdir(), "runner-"));
  mk(agents(home), { recursive: true });
  const old = j(agents(home), "cloud.root.runner.plist");
  wf(old, "<string>--workspace</string>\n    <string>benchws</string>");
  installService({ agent: "claude", workspace: "cloudws", url: "https://api.useroothq.com", os: "darwin", home, run });
  assert.ok(ex(old), "the self-host runner keeps running");
  assert.ok(ex(j(agents(home), "cloud.root.runner.cloudws.plist")));
  assert.deepEqual(installedServices({ os: "darwin", home }).map((w) => w.workspace).sort((a, b) => String(a).localeCompare(String(b))), ["cloudws", null]);
  // Uninstalling one workspace leaves the other.
  assert.equal(uninstallService({ workspace: "cloudws", os: "darwin", home, run }), true);
  assert.ok(ex(old));
  assert.equal(uninstallService({ os: "darwin", home, run }), true);
  assert.equal(installedServices({ os: "darwin", home }).length, 0);

  // Machine-wide runner for the same workspace: replaced, so the workspace isn't read twice.
  home = mkdtempSync(j(tmpdir(), "runner-"));
  mk(agents(home), { recursive: true });
  const same = j(agents(home), "cloud.root.runner.plist");
  wf(same, "<string>--workspace</string>\n    <string>cloudws</string>");
  installService({ agent: "claude", workspace: "cloudws", url: "https://api.useroothq.com", os: "darwin", home, run });
  assert.equal(ex(same), false);
  assert.ok(ex(j(agents(home), "cloud.root.runner.cloudws.plist")));
});

test("a workspace runner removes only its own service", async () => {
  const { removeSelf } = await import("../src/runner.js");
  const { mkdtempSync, mkdirSync: mk, writeFileSync: wf, existsSync: ex } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const { join: j } = await import("node:path");
  const home = mkdtempSync(j(tmpdir(), "runner-"));
  mk(j(home, "Library", "LaunchAgents"), { recursive: true });
  const mine = j(home, "Library", "LaunchAgents", "cloud.root.runner.ws-3.plist");
  const other = j(home, "Library", "LaunchAgents", "cloud.root.runner.plist");
  wf(mine, "x"); wf(other, "x");
  const ran = [];
  assert.equal(removeSelf({ workspace: "ws-3", os: "darwin", home, run: (cmd, args) => { ran.push([cmd, ...args]); return { status: 0 }; } }), true);
  assert.deepEqual(ran, [["launchctl", "remove", "cloud.root.runner.ws-3"]]);
  assert.equal(ex(mine), false);
  assert.ok(ex(other));
});
