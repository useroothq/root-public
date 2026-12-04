// The stack files the npm package carries stay in sync with the repo (GET-1483).
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { BUNDLE_ENTRIES, REPO_DIR, listFiles, stackSource, writeStack } from "../src/selfhost/bundle.js";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

test("every bundled entry exists in the repo", () => {
  for (const e of BUNDLE_ENTRIES) assert.ok(existsSync(join(REPO_DIR, e)), e);
});

test("every ./path the compose files mount is in the bundle", () => {
  const files = listFiles(REPO_DIR);
  const has = (p) => files.includes(p) || files.some((f) => f.startsWith(`${p}/`));
  for (const yaml of ["docker-compose.yaml", "docker-compose.selfhost.yaml", "docker-compose.release.yaml"]) {
    const text = readFileSync(join(REPO_DIR, yaml), "utf8");
    for (const m of text.matchAll(/^\s*-\s*\.\/([^:\s]+):/gm)) {
      if (m[1] === "root.env") continue;
      assert.ok(has(m[1]), `${yaml} mounts ./${m[1]}, which the bundle leaves out: add it to BUNDLE_ENTRIES`);
    }
  }
});

test("nothing private goes in: no supabase/cloud, nothing the public export drops", async () => {
  const files = listFiles(REPO_DIR);
  assert.ok(!files.some((f) => f.startsWith("supabase/cloud/")));
  const lib = join(REPO_DIR, "scripts", "lib", "public-export.mjs");
  if (!existsSync(lib)) return;
  const { excludeMatcher } = await import(lib);
  const excluded = excludeMatcher();
  const leaks = files.filter((f) => excluded(f));
  assert.deepEqual(leaks, []);
});

test("writeStack copies every file byte for byte", () => {
  const dir = mkdtempSync(join(tmpdir(), "root-stack-"));
  const files = writeStack(REPO_DIR, dir);
  assert.ok(files.length > 10);
  assert.ok(files.includes("supabase/schema.sql") && files.includes("supabase/squashed-migrations.txt"));
  for (const f of files) assert.ok(readFileSync(join(REPO_DIR, f)).equals(readFileSync(join(dir, f))), f);
});

test("from a checkout the stack comes from the repo; packed, from selfhost-bundle/", () => {
  const src = stackSource({ bundleDir: join(tmpdir(), "nope-no-bundle") });
  assert.equal(src.from, "repo");
});

test("the bundle script writes a bundle that --check accepts", () => {
  const script = fileURLToPath(new URL("../scripts/bundle-selfhost.mjs", import.meta.url));
  const w = spawnSync(process.execPath, [script], { encoding: "utf8" });
  assert.equal(w.status, 0, w.stderr);
  const c = spawnSync(process.execPath, [script, "--check"], { encoding: "utf8" });
  assert.equal(c.status, 0, c.stderr);
  assert.equal(stackSource().from, "bundle");
});

test("package.json packs the bundle and builds it before every pack", () => {
  assert.equal(pkg.name, "@useroothq/cli");
  assert.ok(pkg.files.includes("selfhost-bundle"));
  assert.match(pkg.scripts.prepack, /bundle-selfhost\.mjs/);
  assert.equal(pkg.bin.root, "src/index.js");
  assert.equal(pkg.bin.root, "src/index.js");
});
