#!/usr/bin/env node
// Copy the self-host stack files from the repo into apps/cli/selfhost-bundle/ (GET-1483), so the
// npm package can set up a server without a clone. Runs as `prepack`, so every `npm pack` and
// `npm publish` carries the files of the commit it was published from.
//
//   node scripts/bundle-selfhost.mjs           write selfhost-bundle/ (from apps/cli)
//   node scripts/bundle-selfhost.mjs --check   exit 1 when selfhost-bundle/ differs from the repo
//
// The list is BUNDLE_ENTRIES in src/selfhost/bundle.js. selfhost-bundle/ is generated: git ignores it.
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUNDLE_DIR, BUNDLE_ENTRIES, MANIFEST, REPO_DIR, listFiles, writeStack } from "../src/selfhost/bundle.js";

const missing = BUNDLE_ENTRIES.filter((e) => !existsSync(join(REPO_DIR, e)));
if (missing.length) {
  console.error(`bundle-selfhost: missing in the repo: ${missing.join(", ")}`);
  process.exit(1);
}

if (process.argv.includes("--check")) {
  const want = listFiles(REPO_DIR);
  const have = existsSync(BUNDLE_DIR) ? listFiles(BUNDLE_DIR) : [];
  const diff = [
    ...want.filter((f) => !have.includes(f)).map((f) => `missing ${f}`),
    ...have.filter((f) => !want.includes(f)).map((f) => `extra ${f}`),
    ...want.filter((f) => have.includes(f) && !readFileSync(join(REPO_DIR, f)).equals(readFileSync(join(BUNDLE_DIR, f)))).map((f) => `changed ${f}`),
  ];
  if (diff.length) {
    console.error(`selfhost-bundle/ is out of date (${diff.length}): run node scripts/bundle-selfhost.mjs`);
    for (const d of diff.slice(0, 20)) console.error(`  ${d}`);
    process.exit(1);
  }
  console.log(`selfhost-bundle/ matches the repo (${want.length} files)`);
  process.exit(0);
}

let commit = null;
try {
  commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { cwd: REPO_DIR, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
} catch { /* not a git checkout */ }

rmSync(BUNDLE_DIR, { recursive: true, force: true });
const files = writeStack(REPO_DIR, BUNDLE_DIR);
writeFileSync(join(BUNDLE_DIR, MANIFEST), JSON.stringify({ commit, files: files.length }, null, 2) + "\n");
console.log(`selfhost-bundle/: ${files.length} files${commit ? ` from ${commit}` : ""}`);
