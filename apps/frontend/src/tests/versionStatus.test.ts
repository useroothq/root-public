// The self-host sidebar shows the running release and whether a newer one is out (GET-1727).
//
// Run: node --test apps/frontend/src/tests/versionStatus.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { parseVersion, releaseStatus, versionLabel } from "../lib/versionStatus.ts";
import { backfillCommand, cliUrlFlag, runnerCommand } from "../lib/getStarted.ts";

test("parseVersion reads plain release numbers, with or without the v", () => {
  assert.deepEqual(parseVersion("0.3.0"), [0, 3, 0]);
  assert.deepEqual(parseVersion("v1.12.4"), [1, 12, 4]);
  assert.equal(parseVersion("latest"), null);
  assert.equal(parseVersion(""), null);
  assert.equal(parseVersion(null), null);
});

test("releaseStatus compares numerically, never calls a newer build out of date", () => {
  assert.equal(releaseStatus("0.3.0", "v0.3.0"), "current");
  assert.equal(releaseStatus("0.3.0", "v0.4.0"), "update");
  assert.equal(releaseStatus("0.9.0", "v0.10.0"), "update");
  assert.equal(releaseStatus("0.4.0", "v0.3.9"), "ahead");
  assert.equal(releaseStatus(null, "v0.3.0"), "unknown");
  assert.equal(releaseStatus("0.3.0", undefined), "unknown");
});

test("versionLabel prints the release, else the short commit, never the word version", () => {
  assert.equal(versionLabel("0.3.0", null), "0.3.0");
  assert.equal(versionLabel("v0.3.0", "abcdef1234"), "0.3.0");
  assert.equal(versionLabel(null, "abcdef1234"), "abcdef1");
  assert.equal(versionLabel(null, null), null);
});

// Every command names its server: the CLI remembers the last one it signed in to (GET-1896).

test("cliUrlFlag names the self-host, and Root Cloud's API on Root Cloud", () => {
  assert.equal(cliUrlFlag("https://app.example.com/"), " --url https://app.example.com");
  assert.equal(cliUrlFlag("http://localhost:8080"), " --url http://localhost:8080");
  assert.equal(cliUrlFlag("https://api.useroothq.com"), " --url https://api.useroothq.com");
  assert.equal(cliUrlFlag("https://app.useroothq.com"), " --url https://api.useroothq.com");
  assert.equal(cliUrlFlag(undefined), "");
  assert.equal(cliUrlFlag("not a url"), "");
});

test("runner and backfill commands carry --url, on a self-host and on Root Cloud", () => {
  assert.equal(
    runnerCommand("ws1", "codex", "https://app.example.com"),
    "npx @useroothq/cli@latest runner install --agent codex --workspace ws1 --url https://app.example.com",
  );
  assert.equal(runnerCommand("ws1", "claude", "https://app.useroothq.com"), "npx @useroothq/cli@latest runner install --agent claude --workspace ws1 --url https://api.useroothq.com");
  assert.equal(backfillCommand("ws1", "https://app.example.com"), "npx @useroothq/cli@latest backfill --workspace ws1 --url https://app.example.com");
  assert.equal(backfillCommand(), "npx @useroothq/cli@latest backfill");
});
