// `root selfhost`, `selfhost status` and `update` (GET-1483), driven with a fake Docker.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  parseComposeVersion, composeVersionOk, domainsFrom, validDomain, parsePs, stackHealth, pullDenied,
  checkDocker, checkDns, collectSettings, envEdit, runSelfhost, runStatus, runUpdate, stackMode, resolveDir, MARKER,
  closingNotes, agentHandoff, cloudPitch, isLocalDomain, DATA_PROVIDERS, runKeys, googleOAuthNote, googleRedirectFor,
  publicIpv4, dnsRecords, ufwMissingPorts,
} from "../src/selfhost/selfhost.js";
import { getEnv } from "../src/selfhost/keys.js";
import { REPO_DIR } from "../src/selfhost/bundle.js";

const healthyPs = ["api", "worker", "mcp", "frontend"].map((s) => JSON.stringify({ Service: s, State: "running", Health: "healthy", Image: `ghcr.io/useroothq/root-${s}:latest` }))
  .concat(JSON.stringify({ Service: "db-schema", State: "exited", ExitCode: 0 })).join("\n");

/** A fake exec: answers by the command line, records every call. */
function fakeExec(answers = {}) {
  const calls = [];
  const exec = (cmd, args, o = {}) => {
    const line = [cmd, ...args].join(" ");
    calls.push({ line, cwd: o.cwd, env: o.env });
    for (const [pat, ans] of Object.entries(answers)) if (line.includes(pat)) return typeof ans === "function" ? ans(line) : ans;
    return { status: 0, stdout: "", stderr: "" };
  };
  return { exec, calls };
}
const dockerOk = {
  "docker info": { status: 0, stdout: "27.0.1" },
  "compose version": { status: 0, stdout: "2.29.1" },
  "ps -a --format json": { status: 0, stdout: healthyPs },
};
const deps = (exec, extra = {}) => ({
  exec, log: () => {}, cliVersion: "0.21.0", cwd: mkdtempSync(join(tmpdir(), "root-cwd-")), env: {},
  ask: async () => { throw new Error("asked"); }, askSecret: async () => { throw new Error("asked"); },
  lookup: async () => [{ address: "10.0.0.1" }], localAddresses: ["10.0.0.1"],
  sleep: async () => {}, now: () => 0,
  // The repo, not selfhost-bundle/: the bundle test rewrites that folder while these run.
  stackSource: () => ({ root: REPO_DIR, from: "repo", commit: null }), ...extra,
});
const flags = { domain: "acme.test", openrouterKey: "sk-or-x", yes: true };

test("compose versions: 2.24 and later pass, newer majors too", () => {
  assert.deepEqual(parseComposeVersion("v2.29.1-desktop.1"), [2, 29, 1]);
  assert.equal(composeVersionOk(parseComposeVersion("2.24.0")), true);
  assert.equal(composeVersionOk(parseComposeVersion("2.23.3")), false);
  assert.equal(composeVersionOk(parseComposeVersion("5.3.1")), true);
  assert.equal(composeVersionOk(null), false);
});

test("domains: one --domain gives app., api. and mcp.; each flag wins", () => {
  assert.deepEqual(domainsFrom({ domain: "https://Acme.test/" }), { app: "app.acme.test", api: "api.acme.test", mcp: "mcp.acme.test" });
  assert.deepEqual(domainsFrom({ domain: "localhost" }), { app: "localhost", api: "api.localhost", mcp: "mcp.localhost" });
  assert.equal(domainsFrom({ domain: "acme.test", apiDomain: "x.acme.test" }).api, "x.acme.test");
  assert.equal(validDomain("app.acme.test"), true);
  assert.equal(validDomain("app.acme.test/x"), false);
});

test("compose ps: both JSON shapes; healthy, waiting and failed", () => {
  const rows = parsePs(healthyPs);
  assert.equal(stackHealth(rows).ready, true);
  const arr = parsePs(JSON.stringify([{ Service: "api", State: "running", Health: "starting" }]));
  assert.deepEqual(stackHealth(arr).waiting, ["api", "worker", "mcp", "frontend"]);
  const bad = parsePs(JSON.stringify({ Service: "db-schema", State: "exited", ExitCode: 3 }));
  assert.deepEqual(stackHealth(bad).failed, ["db-schema"]);
});

test("a denied or missing image is told apart from a network error", () => {
  assert.equal(pullDenied("Error response from daemon: denied"), true);
  assert.equal(pullDenied("manifest unknown"), true);
  assert.equal(pullDenied("dial tcp: i/o timeout"), false);
});

test("checkDocker names what's wrong", () => {
  assert.equal(checkDocker(fakeExec(dockerOk).exec).ok, true);
  const old = checkDocker(fakeExec({ ...dockerOk, "compose version": { status: 0, stdout: "2.20.0" } }).exec);
  assert.match(old.problems[0], /too old/);
  const down = checkDocker(fakeExec({ "docker info": { status: 1 }, "compose version": { status: 0, stdout: "2.29.0" } }).exec);
  assert.match(down.problems[0], /isn't running/);
  const none = checkDocker(fakeExec({ "docker": { status: null, error: { code: "ENOENT" } } }).exec);
  assert.match(none.problems[0], /isn't installed/);
});

test("DNS: warns, never fails, and skips localhost", async () => {
  const d = { app: "app.acme.test", api: "api.acme.test", mcp: "mcp.localhost" };
  const w = await checkDns(d, { lookup: async (h) => (h.startsWith("app") ? [{ address: "1.2.3.4" }] : Promise.reject(new Error("ENOTFOUND"))), localAddresses: ["10.0.0.1"] });
  assert.equal(w.length, 2);
  assert.match(w[0], /points at 1\.2\.3\.4/);
  assert.match(w[1], /doesn't resolve/);
});

test("--yes asks nothing and stops on a missing AI key", async () => {
  await assert.rejects(collectSettings({ domain: "acme.test", yes: true }, { env: {} }), /AI key/);
  const s = await collectSettings({ domain: "acme.test", yes: true }, { env: { ANTHROPIC_API_KEY: "sk-ant-x" } });
  assert.equal(s.anthropicKey, "sk-ant-x");
});

test("interactive: asks for the domain and the key, an sk-ant- key goes to ANTHROPIC_API_KEY", async () => {
  const s = await collectSettings({}, { env: {}, ask: async () => "acme.test", askSecret: async () => "sk-ant-y" });
  assert.equal(s.domains.mcp, "mcp.acme.test");
  assert.equal(s.anthropicKey, "sk-ant-y");
});

test("the access question: Enter or 1 is localhost, 2 asks for the domain (GET-1563)", async () => {
  const asked = [];
  const ask = (answers) => async (q) => { asked.push(q); return answers.shift() ?? ""; };

  // Enter takes the default.
  let s = await collectSettings({}, { env: {}, ask: ask([""]), askSecret: async () => "k" });
  assert.deepEqual(s.domains, { app: "localhost", api: "api.localhost", mcp: "mcp.localhost" });

  // So does an explicit 1.
  s = await collectSettings({}, { env: {}, ask: ask(["1"]), askSecret: async () => "k" });
  assert.equal(s.domains.app, "localhost");

  // 2 asks a second question. (A third follows for telemetry; see the telemetry tests.)
  asked.length = 0;
  s = await collectSettings({}, { env: {}, ask: ask(["2", "acme.test"]), askSecret: async () => "k" });
  assert.equal(s.domains.mcp, "mcp.acme.test");
  assert.match(asked[1], /Your domain/);
});

test("--local is --domain localhost, and works with --yes (GET-1563)", async () => {
  const s = await collectSettings({ local: true, yes: true }, { env: { OPENROUTER_API_KEY: "sk-or-x" } });
  assert.deepEqual(s.domains, { app: "localhost", api: "api.localhost", mcp: "mcp.localhost" });
  // An explicit --domain still wins over --local.
  assert.equal(domainsFrom({ local: true, domain: "acme.test" }).app, "app.acme.test");
});

test("the AI note names where to get a key, and no invented price (GET-1563)", async () => {
  const lines = [];
  await collectSettings({}, { env: {}, ask: async () => "1", askSecret: async () => "k", log: (l) => lines.push(l) });
  const out = lines.join("\n");
  assert.match(out, /openrouter\.ai\/keys/);
  assert.doesNotMatch(out, /\$[0-9]/);
});

test("closingNotes carries the certificate step only on localhost (GET-1563)", () => {
  const local = closingNotes("/srv/root", true);
  assert.match(local, /caddy-root\.crt/);
  assert.match(local, /NODE_EXTRA_CA_CERTS/);
  const domain = closingNotes("/srv/root", false);
  assert.doesNotMatch(domain, /caddy-root\.crt/);
  // Both say how to look at it and how to stop it.
  for (const text of [local, domain]) {
    assert.match(text, /logs -f/);
    assert.match(text, /down/);
    assert.match(text, /github\.com\/useroothq\/root/);
  }
});

test("the Cloud pitch is said before anything is asked, and names Cloud (GET-1563)", () => {
  const pitch = cloudPitch();
  assert.match(pitch, /Prefer not to self-host\?/);
  assert.match(pitch, /free and always will be/);
  assert.match(pitch, /useroothq\.com/);
});

test("isLocalDomain: localhost and its subdomains, nothing else", () => {
  for (const d of ["localhost", "api.localhost", "mcp.localhost"]) assert.equal(isLocalDomain(d), true);
  for (const d of ["acme.test", "localhost.acme.test"]) assert.equal(isLocalDomain(d), false);
});

test("provider keys: flags land in root.env, Enter skips (GET-1574)", async () => {
  const s = await collectSettings(
    { local: true, yes: true, exaKey: "exa-1", blitzKey: "blitz-2" },
    { env: { OPENROUTER_API_KEY: "sk-or-x" } },
  );
  assert.deepEqual(s.providerKeys, { exaKey: "exa-1", blitzKey: "blitz-2" });
  const text = envEdit({ ...s })("");
  assert.equal(getEnv(text, "EXA_API_KEY"), "exa-1");
  assert.equal(getEnv(text, "BLITZ_API_KEY"), "blitz-2");
  // Not given, so not written: an empty key would read as "configured" to the app.
  assert.equal(getEnv(text, "APIFY_TOKEN"), "");

  // Interactive: Enter skips one and a typed value takes.
  // askSecret is the AI key first, then one per provider in order.
  const answers = ["sk-or-key", "", "typed-blitz", ""];
  const s2 = await collectSettings({ domain: "acme.test" }, {
    env: {}, ask: async () => "n", askSecret: async () => answers.shift() ?? "",
  });
  assert.equal(s2.providerKeys.exaKey, undefined);
  assert.equal(s2.providerKeys.blitzKey, "typed-blitz");
});

test("every provider is named, with what it unlocks and where to get a key (GET-1574)", () => {
  assert.deepEqual(DATA_PROVIDERS.map((d) => d.env), ["EXA_API_KEY", "BLITZ_API_KEY", "APIFY_TOKEN"]);
  for (const d of DATA_PROVIDERS) {
    assert.ok(d.unlocks.length > 10, `${d.name} must say what it unlocks`);
    assert.match(d.site, /^https:\/\//);
  }
});

test("selfhost keys: sets one and restarts, and says so when nothing changed (GET-1574)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ns-keys-"));
  writeFileSync(join(dir, MARKER), JSON.stringify({ mode: "release" }));
  writeFileSync(join(dir, "root.env"), "APP_DOMAIN=acme.test\nCOMPOSE_FILE=docker-compose.yaml\n");

  const { exec, calls } = fakeExec(dockerOk);
  const log = [];
  const r = await runKeys({ dir, yes: true, exaKey: "exa-new" }, { exec, log: (l) => log.push(l), cwd: dir });
  assert.deepEqual(r.changed, ["EXA_API_KEY"]);
  assert.equal(r.restarted, true);
  assert.equal(getEnv(readFileSync(join(dir, "root.env"), "utf8"), "EXA_API_KEY"), "exa-new");
  // The restart is the point: without it the file is right and the running app is not.
  assert.ok(calls.some((c) => c.line.includes("up -d")), "must restart");

  const r2 = await runKeys({ dir, yes: true }, { exec, log: (l) => log.push(l), cwd: dir });
  assert.deepEqual(r2.changed, []);
  assert.equal(r2.restarted, false);
});

test("selfhost keys: preserves release COMPOSE_FILE so prebuilt installs never try to build from source (GET-1997)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ns-keys-release-"));
  const releaseCompose = "docker-compose.yaml:docker-compose.selfhost.yaml:docker-compose.release.yaml";
  writeFileSync(join(dir, MARKER), JSON.stringify({ mode: "release" }));
  writeFileSync(join(dir, "root.env"), `APP_DOMAIN=acme.test\nCOMPOSE_FILE=${releaseCompose}\nROOT_VERSION=1.2.3\n`);

  const { exec } = fakeExec(dockerOk);
  await runKeys({ dir, yes: true, exaKey: "exa-release" }, { exec, log: () => {}, cwd: dir });
  const envAfter = readFileSync(join(dir, "root.env"), "utf8");
  assert.equal(getEnv(envAfter, "EXA_API_KEY"), "exa-release");
  assert.equal(getEnv(envAfter, "COMPOSE_FILE"), releaseCompose, "must keep docker-compose.release.yaml");
});

test("selfhost keys: refuses a folder that is not an install, and an unknown provider", async () => {
  const empty = mkdtempSync(join(tmpdir(), "ns-none-"));
  const { exec } = fakeExec(dockerOk);
  await assert.rejects(runKeys({ dir: empty, yes: true }, { exec, log: () => {}, cwd: empty }), /No Root install/);

  const dir = mkdtempSync(join(tmpdir(), "ns-keys2-"));
  writeFileSync(join(dir, MARKER), JSON.stringify({ mode: "release" }));
  writeFileSync(join(dir, "root.env"), "APP_DOMAIN=acme.test\n");
  await assert.rejects(runKeys({ dir, yes: true, provider: "bogus" }, { exec, log: () => {}, cwd: dir }), /Unknown provider/);
});

test("envEdit pins ROOT_VERSION in release mode only", () => {
  const e = envEdit({ domains: { app: "a.x", api: "b.x", mcp: "c.x" }, openrouterKey: "k", mode: "release" });
  assert.equal(getEnv(e(""), "ROOT_VERSION"), "latest");
  assert.equal(getEnv(envEdit({ mode: "release", version: "1.2.3" })("ROOT_VERSION=1.0.0\n"), "ROOT_VERSION"), "1.2.3");
  assert.equal(getEnv(envEdit({ mode: "source" })(""), "ROOT_VERSION"), "");
});

test("dry run, release mode: writes the stack and root.env, starts nothing", async () => {
  const { exec, calls } = fakeExec(dockerOk);
  const d = deps(exec);
  const r = await runSelfhost({ ...flags, dryRun: true }, d);
  assert.equal(r.dir, join(d.cwd, "root"));
  for (const f of ["docker-compose.yaml", "docker-compose.release.yaml", "deploy/selfhost/Caddyfile", "supabase/schema.sql", MARKER]) assert.ok(existsSync(join(r.dir, f)), f);
  const env = readFileSync(r.envPath, "utf8");
  assert.equal(getEnv(env, "APP_DOMAIN"), "app.acme.test");
  assert.equal(getEnv(env, "OPENROUTER_API_KEY"), "sk-or-x");
  assert.equal(getEnv(env, "ROOT_VERSION"), "latest");
  assert.match(getEnv(env, "COMPOSE_FILE"), /docker-compose\.release\.yaml$/);
  assert.equal(r.link, "https://app.acme.test/signup");
  assert.ok(!calls.some((c) => / (pull|up) /.test(c.line)), "no pull or up");
});

test("release mode: pulls, starts without building, waits, prints the link", async () => {
  const { exec, calls } = fakeExec(dockerOk);
  const lines = [];
  const r = await runSelfhost(flags, deps(exec, { log: (l) => lines.push(l) }));
  const ran = calls.map((c) => c.line);
  assert.ok(ran.some((l) => l.endsWith("pull api worker mcp frontend")));
  assert.ok(ran.some((l) => l.endsWith("up -d --no-build")));
  const pull = calls.find((c) => c.line.includes(" pull "));
  assert.equal(pull.cwd, r.dir);
  assert.match(pull.env.COMPOSE_FILE, /release/);
  assert.ok(lines.join("\n").includes(r.link));
});

test("release mode: a denied pull says the images aren't public and suggests --source", async () => {
  const { exec } = fakeExec({ ...dockerOk, " pull ": { status: 1, stderr: "Error response from daemon: denied" }, "image inspect": { status: 1 } });
  await assert.rejects(runSelfhost(flags, deps(exec)), /aren't public yet[\s\S]*--source/);
});

test("release mode: Compose warning 'must be built from source' (exit 0) still counts as not pulled", async () => {
  const { exec } = fakeExec({ ...dockerOk, " pull ": { status: 0, stderr: "WARNING: Some service image(s) must be built from source" }, "image inspect ghcr.io/useroothq/root-api": { status: 1 } });
  await assert.rejects(runSelfhost(flags, deps(exec)), /root-api:latest: access denied or not found[\s\S]*--source/);
});

test("release mode: a pull that fails for another reason shows Compose's output", async () => {
  const { exec } = fakeExec({ ...dockerOk, " pull ": { status: 1, stderr: "read-only file system" }, "image inspect": { status: 1 } });
  await assert.rejects(runSelfhost(flags, deps(exec)), /pull failed:\nread-only file system/);
});

test("waiting stops early when db-schema fails, with the logs command", async () => {
  const { exec } = fakeExec({ ...dockerOk, "ps -a --format json": { status: 0, stdout: JSON.stringify({ Service: "db-schema", State: "exited", ExitCode: 1 }) } });
  await assert.rejects(runSelfhost(flags, deps(exec)), /db-schema stopped[\s\S]*logs --tail=100 db-schema/);
});

test("waiting times out with the services still starting", async () => {
  let t = 0;
  const { exec } = fakeExec({ ...dockerOk, "ps -a --format json": { status: 0, stdout: JSON.stringify({ Service: "api", State: "running", Health: "starting" }) } });
  await assert.rejects(runSelfhost({ ...flags, timeout: 60 }, deps(exec, { now: () => (t += 30_000) })), /Still not healthy/);
});

test("Docker missing stops a real run, not a dry run", async () => {
  const { exec } = fakeExec({ "docker info": { status: 1 }, "compose version": { status: 1 } });
  await assert.rejects(runSelfhost(flags, deps(exec)), /Fix Docker first/);
  await runSelfhost({ ...flags, dryRun: true }, deps(exec));
});

test("refuses a non-empty folder that isn't a Root install", async () => {
  const d = deps(fakeExec(dockerOk).exec);
  mkdirSync(join(d.cwd, "root"));
  writeFileSync(join(d.cwd, "root", "something.txt"), "x");
  await assert.rejects(runSelfhost(flags, d), /isn't empty/);
});

test("source mode clones the repo and builds", async () => {
  const d0 = mkdtempSync(join(tmpdir(), "root-src-"));
  const { exec, calls } = fakeExec({
    ...dockerOk,
    "git clone": (line) => { const dir = line.split(" ").pop(); mkdirSync(join(dir, ".git"), { recursive: true }); writeFileSync(join(dir, "root.env.example"), "APP_DOMAIN=app.yourdomain.com\n"); return { status: 0 }; },
    "rev-parse": { status: 0, stdout: "abc1234\n" },
  });
  const r = await runSelfhost({ ...flags, source: true, dir: join(d0, "ns") }, deps(exec));
  assert.ok(calls.some((c) => c.line.startsWith("git clone --depth 1 https://github.com/useroothq/root-public.git")));
  assert.ok(calls.some((c) => c.line.endsWith("up -d --build")));
  const env = readFileSync(r.envPath, "utf8");
  assert.equal(getEnv(env, "COMPOSE_FILE"), "docker-compose.yaml:docker-compose.selfhost.yaml");
  assert.equal(getEnv(env, "APP_COMMIT"), "abc1234");
  assert.equal(getEnv(env, "ROOT_VERSION"), "");
  assert.equal(stackMode(r.dir), "source");
});

test("--repo overrides the public repo --source clones", async () => {
  const { exec, calls } = fakeExec({ ...dockerOk, "git clone": { status: 128 } });
  await assert.rejects(runSelfhost({ ...flags, source: true, repo: "https://example.com/fork.git" }, deps(exec)), /fork\.git/);
  assert.ok(calls.some((c) => c.line.startsWith("git clone --depth 1 https://example.com/fork.git")));
});

test("a failed clone names the repo it tried", async () => {
  const { exec } = fakeExec({ ...dockerOk, "git clone": { status: 128 } });
  await assert.rejects(runSelfhost({ ...flags, source: true }, deps(exec)), /git clone failed for https:\/\/github\.com\/useroothq\/root-public\.git/);
});

test("status shows containers, and the setup link while there is no owner", async () => {
  const d = deps(fakeExec(dockerOk).exec);
  const { dir } = await runSelfhost({ ...flags, dryRun: true }, d);
  const lines = [];
  const { exec } = fakeExec({ ...dockerOk, "psql": { status: 0, stdout: "0\n" } });
  const s = await runStatus({ dir }, { ...d, exec, log: (l) => lines.push(l) });
  assert.equal(s.healthy, true);
  assert.equal(s.noOwner, true);
  assert.match(lines.join("\n"), /https:\/\/app\.acme\.test\/signup\b/);
  assert.match(lines.join("\n"), /root-api:latest/);
});

test("update, release mode: moves ROOT_VERSION, keeps the secrets, pulls and restarts", async () => {
  const d = deps(fakeExec(dockerOk).exec);
  const { dir, envPath } = await runSelfhost({ ...flags, dryRun: true }, d);
  const before = readFileSync(envPath, "utf8");
  const { exec, calls } = fakeExec(dockerOk);
  await runUpdate({ dir, version: "1.4.0" }, { ...d, exec });
  const after = readFileSync(envPath, "utf8");
  assert.equal(getEnv(after, "ROOT_VERSION"), "1.4.0");
  assert.equal(getEnv(after, "SUPABASE_JWT_SECRET"), getEnv(before, "SUPABASE_JWT_SECRET"));
  assert.ok(calls.some((c) => c.line.endsWith("pull api worker mcp frontend")));
});

test("update without --version keeps a pinned release", async () => {
  const d = deps(fakeExec(dockerOk).exec);
  const { dir, envPath } = await runSelfhost({ ...flags, version: "1.2.3", dryRun: true }, d);
  await runUpdate({ dir }, { ...d, exec: fakeExec(dockerOk).exec });
  assert.equal(getEnv(readFileSync(envPath, "utf8"), "ROOT_VERSION"), "1.2.3");
});

test("a pull that fails on the network stops, even with an older image on the machine", async () => {
  const { exec } = fakeExec({ ...dockerOk, " pull ": { status: 1, stderr: "dial tcp: i/o timeout" } });
  await assert.rejects(runSelfhost(flags, deps(exec)), /pull failed:\ndial tcp/);
});

test("update, source mode: runs ./update.sh, with ROOT_VERSION when --version is given", async () => {
  const dir = mkdtempSync(join(tmpdir(), "root-up-"));
  writeFileSync(join(dir, MARKER), JSON.stringify({ mode: "source" }));
  writeFileSync(join(dir, "root.env"), "COMPOSE_FILE=docker-compose.yaml:docker-compose.selfhost.yaml\n");
  const { exec, calls } = fakeExec(dockerOk);
  await runUpdate({ dir, version: "1.2.3" }, deps(exec));
  const sh = calls.find((c) => c.line === "bash ./update.sh");
  assert.equal(sh.env.ROOT_VERSION, "1.2.3");
});

test("resolveDir: --dir, else this folder when it is a stack, else ./root", () => {
  const cwd = mkdtempSync(join(tmpdir(), "root-dir-"));
  assert.equal(resolveDir(null, cwd), join(cwd, "root"));
  writeFileSync(join(cwd, "root.env"), "");
  writeFileSync(join(cwd, "docker-compose.selfhost.yaml"), "");
  assert.equal(resolveDir(null, cwd), cwd);
  assert.equal(resolveDir("x", cwd), join(cwd, "x"));
  assert.ok(existsSync(REPO_DIR));
});

test("Google OAuth client: flags land in root.env, and half a client stops (GET-1720)", async () => {
  const s = await collectSettings(
    { local: true, yes: true, googleClientId: "id.apps.googleusercontent.com", googleClientSecret: "GOCSPX-s" },
    { env: { OPENROUTER_API_KEY: "sk-or-x" } },
  );
  const text = envEdit({ ...s })("");
  assert.equal(getEnv(text, "GOOGLE_CLIENT_ID"), "id.apps.googleusercontent.com");
  assert.equal(getEnv(text, "GOOGLE_CLIENT_SECRET"), "GOCSPX-s");
  await assert.rejects(
    collectSettings({ local: true, yes: true, googleClientId: "id" }, { env: { OPENROUTER_API_KEY: "sk-or-x" } }),
    /both --google-client-id and --google-client-secret/,
  );
  // Not given, so not written.
  const none = envEdit(await collectSettings({ local: true, yes: true }, { env: { OPENROUTER_API_KEY: "k" } }))("");
  assert.equal(getEnv(none, "GOOGLE_CLIENT_ID"), "");
});

test("Google OAuth client: asked as a yes/no, Enter skips, yes asks for both (GET-1720)", async () => {
  const lines = [];
  const asks = [];
  const skip = await collectSettings({ domain: "acme.test" }, {
    env: {}, log: (l) => lines.push(l),
    ask: async (q) => { asks.push(q); return ""; }, askSecret: async () => "sk-or-key",
  });
  assert.deepEqual(skip.google, { clientId: "", clientSecret: "" });
  assert.ok(asks.some((q) => /Google OAuth client now\? \[y\/N\]/.test(q)));
  assert.ok(lines.join("\n").includes("https://api.acme.test/api/oauth/google/callback"));

  const answers = { ask: ["y", "cid", "n"], secret: ["sk-or-key", "", "", "", "csecret"] };
  const yes = await collectSettings({ domain: "acme.test" }, {
    env: {}, ask: async (q) => (/^Share telemetry/.test(q) ? "n" : answers.ask.shift() ?? ""),
    askSecret: async () => answers.secret.shift() ?? "",
  });
  assert.deepEqual(yes.google, { clientId: "cid", clientSecret: "csecret" });

  // Already in root.env: not asked again.
  const asked = [];
  await collectSettings({ domain: "acme.test" }, {
    env: {}, existing: "OPENROUTER_API_KEY=k\nGOOGLE_CLIENT_ID=cid\n",
    ask: async (q) => { asked.push(q); return ""; }, askSecret: async () => "",
  });
  assert.ok(!asked.some((q) => /Google/.test(q)));
});

test("Google OAuth note: the redirect for this install, and the localhost caveat (GET-1720)", () => {
  assert.equal(googleRedirectFor("api.acme.test"), "https://api.acme.test/api/oauth/google/callback");
  assert.ok(!/localhost, Google may refuse/.test(googleOAuthNote("api.acme.test")));
  assert.match(googleOAuthNote("api.localhost"), /On localhost, Google may refuse/);
  assert.match(googleOAuthNote("api.acme.test"), /#gmail-and-google-calendar/);
});

test("selfhost keys google: sets both halves and restarts (GET-1720)", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ns-keys-g-"));
  writeFileSync(join(dir, MARKER), JSON.stringify({ mode: "release" }));
  writeFileSync(join(dir, "root.env"), "API_DOMAIN=api.acme.test\nCOMPOSE_FILE=docker-compose.yaml\n");
  const { exec, calls } = fakeExec(dockerOk);
  const r = await runKeys({ dir, yes: true, provider: "google", googleClientId: "cid", googleClientSecret: "cs" },
    { exec, log: () => {}, cwd: dir });
  assert.deepEqual(r.changed, ["GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
  assert.equal(r.restarted, true);
  const env = readFileSync(join(dir, "root.env"), "utf8");
  assert.equal(getEnv(env, "GOOGLE_CLIENT_SECRET"), "cs");
  assert.ok(calls.some((c) => c.line.endsWith("up -d")));
  await assert.rejects(runKeys({ dir, yes: true, provider: "google", googleClientId: "cid" }, { exec, log: () => {}, cwd: dir }), /both/);
});

test("closingNotes hands off to an agent: Claude Code everywhere, web agents only on a domain (GET-1716)", () => {
  const local = closingNotes("/srv/root", true, "mcp.localhost");
  assert.match(local, /claude mcp add --transport http root https:\/\/mcp\.localhost\/mcp/);
  assert.match(local, /NODE_EXTRA_CA_CERTS="\$PWD\/caddy-root\.crt" claude mcp add/);
  assert.match(local, /claude\.ai and ChatGPT cannot reach localhost/);
  const domain = closingNotes("/srv/root", false, "mcp.root.acme.example");
  assert.match(domain, /custom connector with the URL https:\/\/mcp\.root\.acme\.example\/mcp/);
  assert.doesNotMatch(domain, /NODE_EXTRA_CA_CERTS/);
  assert.match(domain, /Set up Root for me/);
  assert.doesNotMatch(closingNotes("/srv/root", false), /Connect your agent/, "no MCP domain, no hand-off");
  assert.equal(agentHandoff("mcp.x.example", false).includes("https://mcp.x.example/mcp"), true);
});

// ── DNS and firewall before a domain install (GET-1729) ──────────────────────────────────────

test("publicIpv4 skips private, loopback and CGNAT addresses", () => {
  assert.equal(publicIpv4(["10.0.0.5", "172.17.0.1", "192.168.1.2", "100.90.1.1", "2.31.92.184", "fe80::1"]), "2.31.92.184");
  assert.equal(publicIpv4(["10.0.0.5"]), null);
  assert.equal(publicIpv4(), null);
});

test("dnsRecords lists the three A records at this server", () => {
  const d = domainsFrom({ domain: "acme.test" });
  const lines = dnsRecords(d, "2.31.92.184");
  assert.equal(lines.length, 4);
  for (const name of ["app.acme.test", "api.acme.test", "mcp.acme.test"]) assert.ok(lines.some((l) => l.includes(name) && l.includes("2.31.92.184")));
  assert.match(dnsRecords(d, null).join("\n"), /public IP/);
});

test("ufwMissingPorts reads ufw status", () => {
  assert.deepEqual(ufwMissingPorts("Status: inactive\n"), []);
  assert.deepEqual(ufwMissingPorts(""), []);
  const head = "Status: active\n\nTo                         Action      From\n--                         ------      ----\n";
  assert.deepEqual(ufwMissingPorts(head + "22/tcp                     ALLOW       Anywhere\n"), [80, 443]);
  assert.deepEqual(ufwMissingPorts(head + "22/tcp   ALLOW   Anywhere\n80/tcp   ALLOW   Anywhere\n"), [443]);
  assert.deepEqual(ufwMissingPorts(head + "80,443/tcp   ALLOW   Anywhere\n"), []);
  assert.deepEqual(ufwMissingPorts(head + "Nginx Full   ALLOW   Anywhere\n"), []);
  assert.deepEqual(ufwMissingPorts(head + "80:443/tcp   ALLOW   Anywhere\n"), []);
  assert.deepEqual(ufwMissingPorts(head + "443/tcp   DENY   Anywhere\n80   ALLOW   Anywhere\n"), [443]);
});

test("domain install waits for DNS: shows the records, re-checks, carries on when they resolve", async () => {
  const { exec } = fakeExec(dockerOk);
  const lines = [];
  let resolved = false;
  const asks = [];
  await runSelfhost({ domain: "acme.test", openrouterKey: "sk-or-x", dir: mkdtempSync(join(tmpdir(), "ns-dns-")) }, deps(exec, {
    log: (l) => lines.push(l),
    localAddresses: ["2.31.92.184"],
    lookup: async () => (resolved ? [{ address: "2.31.92.184" }] : [{ address: "9.9.9.9" }]),
    ask: async (q) => { asks.push(q); if (/check again/.test(q)) resolved = true; return /Start it now/.test(q) ? "n" : ""; },
    askSecret: async () => "",
  }));
  const out = lines.join("\n");
  assert.match(out, /public IP: 2\.31\.92\.184/);
  assert.match(out, /A   app\.acme\.test\s+2\.31\.92\.184/);
  assert.equal(asks.filter((q) => /check again/.test(q)).length, 1);
  assert.match(out, /All three point at this machine/);
});

test("domain install: q at the DNS prompt stops before anything is written", async () => {
  const { exec } = fakeExec(dockerOk);
  const dir = join(mkdtempSync(join(tmpdir(), "ns-dnsq-")), "root");
  await assert.rejects(runSelfhost({ domain: "acme.test", openrouterKey: "sk-or-x", dir }, deps(exec, {
    lookup: async () => [], ask: async (q) => (/check again/.test(q) ? "q" : ""), askSecret: async () => "",
  })), (e) => e.code === 0 && /DNS records/.test(e.message));
  assert.equal(existsSync(join(dir, "root.env")), false);
});

test("--yes never waits on DNS; it warns and goes on", async () => {
  const { exec } = fakeExec(dockerOk);
  const lines = [];
  const r = await runSelfhost({ ...flags, dir: mkdtempSync(join(tmpdir(), "ns-dnsy-")) }, deps(exec, { lookup: async () => [], log: (l) => lines.push(l) }));
  assert.equal(r.started, true);
  assert.match(lines.join("\n"), /doesn't resolve yet/);
});

test("on Linux, a ufw that blocks 80/443 is offered open; no is answered with the command", async () => {
  const ufw = { "ufw status": { status: 0, stdout: "Status: active\n\n22/tcp   ALLOW   Anywhere\n" } };
  const opened = fakeExec({ ...dockerOk, ...ufw });
  await runSelfhost({ domain: "acme.test", openrouterKey: "sk-or-x", dir: mkdtempSync(join(tmpdir(), "ns-ufw-")) }, deps(opened.exec, {
    platform: "linux", ask: async (q) => (/Start it now/.test(q) ? "n" : ""), askSecret: async () => "",
  }));
  assert.ok(opened.calls.some((c) => c.line === "ufw allow 80/tcp"));
  assert.ok(opened.calls.some((c) => c.line === "ufw allow 443/tcp"));

  const declined = fakeExec({ ...dockerOk, ...ufw });
  const lines = [];
  await runSelfhost({ domain: "acme.test", openrouterKey: "sk-or-x", dir: mkdtempSync(join(tmpdir(), "ns-ufw2-")) }, deps(declined.exec, {
    platform: "linux", log: (l) => lines.push(l), ask: async (q) => (/Open 80/.test(q) || /Start it now/.test(q) ? "n" : ""), askSecret: async () => "",
  }));
  assert.ok(!declined.calls.some((c) => c.line.startsWith("ufw allow")));
  assert.match(lines.join("\n"), /sudo ufw allow 80\/tcp && sudo ufw allow 443\/tcp/);

  // Not Linux, or a localhost install: ufw is never touched.
  const mac = fakeExec({ ...dockerOk, ...ufw });
  await runSelfhost({ ...flags, dir: mkdtempSync(join(tmpdir(), "ns-ufw3-")) }, deps(mac.exec, { platform: "darwin" }));
  assert.ok(!mac.calls.some((c) => c.line.startsWith("ufw")));
});

test("closing notes on a domain explain a stale DNS answer; localhost does not", () => {
  const notes = closingNotes("/srv/root", false, "mcp.acme.test", { appDomain: "app.acme.test", apiDomain: "api.acme.test" });
  assert.match(notes, /dig \+short app\.acme\.test/);
  assert.match(notes, /\/etc\/hosts:\s+<server IP>\s+app\.acme\.test api\.acme\.test mcp\.acme\.test/);
  assert.doesNotMatch(closingNotes("/srv/root", true, "mcp.localhost", { appDomain: "app.localhost" }), /dig \+short/);
});

// GET-1740: no model key, all AI on Codex.
test("Enter at the key prompt runs all AI on Codex", async () => {
  const s = await collectSettings({ local: true, telemetry: false }, {
    ask: async () => "", askSecret: async () => "", env: {}, existing: "",
  });
  assert.equal(s.codex, true);
  assert.equal(s.openrouterKey, "");
  const env = envEdit({ ...s, mode: "release" })("");
  assert.equal(getEnv(env, "ROOT_AI_RUNS_ON"), "codex");
});

test("--codex with --yes needs no key, and a key given wins over it", async () => {
  const a = await collectSettings({ local: true, yes: true, codex: true }, { env: {} });
  assert.equal(a.codex, true);
  const b = await collectSettings({ local: true, yes: true, codex: true, openrouterKey: "sk-or-x" }, { env: {} });
  assert.equal(b.codex, false);
  await assert.rejects(collectSettings({ local: true, yes: true }, { env: {} }), /--codex/);
});
