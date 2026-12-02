// Opt-in self-host telemetry (GET-1566). The point of these tests is the promises in DISCLOSURE:
// off unless someone said yes, and nothing identifying ever leaves the machine.
import { test } from "node:test";
import assert from "node:assert/strict";
import { CLI_EVENTS, DISCLOSURE, capture, eventBody, newDeploymentId, telemetryOn } from "../src/selfhost/telemetry.js";
import { collectSettings, envEdit } from "../src/selfhost/selfhost.js";
import { getEnv } from "../src/selfhost/keys.js";

const KEY = "phc_test";
const ID = "11111111-2222-3333-4444-555555555555";

test("no answer is a no: --yes alone never turns telemetry on", async () => {
  const s = await collectSettings({ local: true, yes: true }, { env: { OPENROUTER_API_KEY: "sk-or-x" } });
  assert.equal(s.telemetry, false);
  assert.equal(getEnv(envEdit({ ...s })(""), "DISABLE_TELEMETRY"), "true");
  // And with nobody opted in, no id is minted.
  assert.equal(getEnv(envEdit({ ...s, deploymentId: ID })(""), "DEPLOYMENT_ID"), "");
});

test("--telemetry opts in, and writes the id once", async () => {
  const s = await collectSettings({ local: true, yes: true, telemetry: true }, { env: { OPENROUTER_API_KEY: "sk-or-x" } });
  assert.equal(s.telemetry, true);
  const text = envEdit({ ...s, deploymentId: ID })("");
  assert.equal(getEnv(text, "DISABLE_TELEMETRY"), "false");
  assert.equal(getEnv(text, "DEPLOYMENT_ID"), ID);
  // A second run keeps the id that is already there: one install, one id.
  assert.equal(getEnv(envEdit({ ...s, deploymentId: "a-new-one" })(text), "DEPLOYMENT_ID"), ID);
});

test("the question defaults to no, and only an explicit yes turns it on", async () => {
  // Answer the telemetry question only; every other question (the Google OAuth one) gets Enter.
  const run = (telemetryAnswer) => collectSettings({ domain: "acme.test" },
    { env: {}, ask: async (q) => (/^Share telemetry/.test(q) ? telemetryAnswer : ""), askSecret: async () => "k" });
  assert.equal((await run("")).telemetry, false);      // Enter
  assert.equal((await run("n")).telemetry, false);
  assert.equal((await run("nope")).telemetry, false);  // anything unrecognised
  assert.equal((await run("y")).telemetry, true);
  assert.equal((await run("YES")).telemetry, true);
});

test("DO_NOT_TRACK and DISABLE_TELEMETRY each switch it off on their own", () => {
  assert.equal(telemetryOn({ env: {} }), true);
  assert.equal(telemetryOn({ env: { DO_NOT_TRACK: "1" } }), false);
  assert.equal(telemetryOn({ env: { DISABLE_TELEMETRY: "true" } }), false);
  assert.equal(telemetryOn({ envText: "DISABLE_TELEMETRY=true\n", env: {} }), false);
  assert.equal(telemetryOn({ envText: 'DISABLE_TELEMETRY="true"\n', env: {} }), false);
  // A plain "off" value is not a switch-off: only truthy values are.
  assert.equal(telemetryOn({ envText: "DISABLE_TELEMETRY=false\n", env: {} }), true);
  assert.equal(telemetryOn({ env: { DO_NOT_TRACK: "0" } }), true);
});

test("nothing identifying is in the body: no domain, no key, no email", () => {
  const body = eventBody({
    deploymentId: ID,
    event: "selfhost_finished",
    properties: { mode: "release", local: false, cli: "0.21.0" },
  }, KEY);
  const wire = JSON.stringify(body);
  for (const secret of ["acme.test", "root.acme.com", "sk-or-", "sk-ant-", "@", "root.env"]) {
    assert.ok(!wire.includes(secret), `telemetry body must not carry ${secret}: ${wire}`);
  }
  assert.equal(body.distinct_id, ID);
  assert.equal(body.properties.$lib, "root-cli");
  // The shape of the install, and that is all.
  assert.deepEqual(Object.keys(body.properties).sort(),
    ["$lib", "arch", "cli", "local", "mode", "node", "os", "os_release"]);
});

test("no key, or an event outside the plan, sends nothing", () => {
  assert.equal(eventBody({ deploymentId: ID, event: "selfhost_started" }, ""), null);
  assert.equal(eventBody({ deploymentId: ID, event: "made_up" }, KEY), null);
  assert.equal(eventBody({ deploymentId: "", event: "selfhost_started" }, KEY), null);
  assert.deepEqual([...CLI_EVENTS], ["selfhost_started", "selfhost_finished", "selfhost_stopped"]);
});

test("a dead endpoint is never the install's problem", async () => {
  const boom = () => Promise.reject(new Error("network is down"));
  assert.equal(await capture({ deploymentId: ID, event: "selfhost_started" }, { fetchImpl: boom, apiKey: KEY }), false);
  const sad = async () => ({ ok: false, status: 500 });
  assert.equal(await capture({ deploymentId: ID, event: "selfhost_started" }, { fetchImpl: sad, apiKey: KEY }), false);
  // Without a key it does not even reach fetch.
  let called = false;
  await capture({ deploymentId: ID, event: "selfhost_started" }, { fetchImpl: () => { called = true; }, apiKey: "" });
  assert.equal(called, false);
});

test("the disclosure says what it sends, what it never sends, and how to stop it", () => {
  for (const promise of ["What we send", "What we never send", "DISABLE_TELEMETRY", "DEPLOYMENT_ID"]) {
    assert.match(DISCLOSURE, new RegExp(promise));
  }
  assert.match(DISCLOSURE, /never sends us what it reads/);
  assert.notEqual(newDeploymentId(), newDeploymentId());
});
