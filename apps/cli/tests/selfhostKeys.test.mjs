// The shared keys core (GET-1483): scripts/selfhost-keys.mjs and `root selfhost` both use it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  applySelfhostKeys, cloudEnvReasons, getEnv, setEnv, setupLink, writeSelfhostEnv,
  DEFAULT_COMPOSE_FILE, RELEASE_COMPOSE_FILE,
} from "../src/selfhost/keys.js";

const base = "APP_DOMAIN=app.example.com\nAPI_DOMAIN=api.example.com\nMCP_DOMAIN=mcp.example.com\n";

test("applySelfhostKeys writes every secret, leaves SELFHOST_SETUP_TOKEN opt-in, and a second run keeps them", () => {
  const first = applySelfhostKeys(base);
  for (const k of ["POSTGRES_PASSWORD", "SUPABASE_JWT_SECRET", "SUPABASE_ANON_KEY", "SUPABASE_SERVICE_ROLE_KEY", "ENCRYPTION_KEY", "WORKER_SECRET"]) {
    assert.ok(getEnv(first.text, k), `${k} set`);
  }
  assert.equal(first.setupToken, "");
  assert.equal(getEnv(first.text, "SELFHOST_SETUP_TOKEN"), "");
  assert.equal(setupLink(first.appDomain, first.setupToken), "https://app.example.com/signup");
  assert.equal(getEnv(first.text, "VITE_SUPABASE_URL"), "https://app.example.com");
  assert.equal(getEnv(first.text, "COMPOSE_FILE"), DEFAULT_COMPOSE_FILE);
  const second = applySelfhostKeys(first.text);
  assert.equal(second.text, first.text);
  assert.deepEqual(second.changed, []);
  // Opt-in SELFHOST_SETUP_TOKEN is preserved and included in setupLink when set.
  const withToken = applySelfhostKeys(`${base}SELFHOST_SETUP_TOKEN=st_custom\n`);
  assert.equal(withToken.setupToken, "st_custom");
  assert.equal(setupLink(withToken.appDomain, withToken.setupToken), "https://app.example.com/signup?setup=st_custom");
});

test("release mode names docker-compose.release.yaml in COMPOSE_FILE, and keeps every secret", () => {
  const first = applySelfhostKeys(base);
  const rel = applySelfhostKeys(first.text, { composeFile: RELEASE_COMPOSE_FILE });
  assert.equal(getEnv(rel.text, "COMPOSE_FILE"), "docker-compose.yaml:docker-compose.selfhost.yaml:docker-compose.release.yaml");
  assert.deepEqual(rel.changed, ["COMPOSE_FILE"]);
  assert.equal(getEnv(rel.text, "SUPABASE_JWT_SECRET"), getEnv(first.text, "SUPABASE_JWT_SECRET"));
});

test("placeholders from root.env.example count as unset", () => {
  const out = applySelfhostKeys("APP_DOMAIN=app.yourdomain.com\nSUPABASE_SERVICE_ROLE_KEY=eyJ...\n");
  assert.equal(out.appDomain, "");
  assert.notEqual(getEnv(out.text, "SUPABASE_SERVICE_ROLE_KEY"), "eyJ...");
  assert.equal(setupLink(out.appDomain, "st_x"), "https://<APP_DOMAIN>/signup?setup=st_x");
});

test("cloudEnvReasons spots a Cloud or external-Supabase file", () => {
  assert.deepEqual(cloudEnvReasons(base), []);
  assert.equal(cloudEnvReasons("SUPABASE_URL=https://abc.supabase.co\n").length, 1);
  assert.equal(cloudEnvReasons("CLERK_SECRET_KEY=sk_live_x\n").length, 1);
  assert.deepEqual(cloudEnvReasons("CLERK_SECRET_KEY=\n"), []);
});

test("setEnv replaces or appends", () => {
  assert.equal(setEnv("A=1\n", "A", "2"), "A=2\n");
  assert.equal(setEnv("A=1", "B", "2"), "A=1\nB=2\n");
});

test("writeSelfhostEnv applies the caller's edit first, writes mode 600, and refuses a Cloud file", () => {
  const dir = mkdtempSync(join(tmpdir(), "root-keys-"));
  const file = join(dir, "root.env");
  const out = writeSelfhostEnv(file, { edit: (t) => setEnv(t, "APP_DOMAIN", "app.acme.test") });
  assert.equal(out.created, true);
  const text = readFileSync(file, "utf8");
  assert.equal(getEnv(text, "VITE_SUPABASE_URL"), "https://app.acme.test");
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
  writeFileSync(file, "CLERK_SECRET_KEY=sk_live_x\n");
  assert.ok(writeSelfhostEnv(file).refused);
});
