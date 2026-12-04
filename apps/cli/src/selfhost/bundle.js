// The self-host stack files the npm package carries (GET-1483), so `root selfhost` can set up a
// server without a clone. `npm pack` copies them from the repo into selfhost-bundle/
// (scripts/bundle-selfhost.mjs, the prepack step); tests/selfhostBundle.test.mjs keeps the list
// honest. Run from a checkout, the CLI reads them straight from the repo instead.
//
// Only what the bundled stack mounts or reads: the compose files, Caddy's config, the database
// scripts, and the open-source schema with its migrations. Never supabase/cloud (Cloud's own tables).

import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const BUNDLE_ENTRIES = [
  "docker-compose.yaml",
  "docker-compose.selfhost.yaml",
  "docker-compose.release.yaml",
  "Caddyfile",
  "root.env.example",
  "deploy/selfhost",
  "supabase/schema.sql",
  "supabase/migrations",
  "supabase/schema-baseline-migrations.txt",
  "supabase/squashed-migrations.txt",
];

export const MANIFEST = "bundle.json";

const here = dirname(fileURLToPath(import.meta.url));
export const PACKAGE_DIR = join(here, "..", "..");
export const BUNDLE_DIR = join(PACKAGE_DIR, "selfhost-bundle");
export const REPO_DIR = join(PACKAGE_DIR, "..", "..");

/** Every file under the entries, relative to root with forward slashes, sorted. Missing entries are skipped. */
export function listFiles(root, entries = BUNDLE_ENTRIES) {
  const out = [];
  const walk = (abs) => {
    if (statSync(abs).isDirectory()) {
      for (const name of readdirSync(abs)) walk(join(abs, name));
    } else {
      out.push(relative(root, abs).split(sep).join("/"));
    }
  };
  for (const e of entries) {
    const abs = join(root, e);
    if (existsSync(abs)) walk(abs);
  }
  return out.sort();
}

/**
 * Where the stack files come from: the packed bundle, or the repo when the CLI runs from a checkout.
 * -> { root, from: "bundle" | "repo", commit } or null.
 */
export function stackSource({ bundleDir = BUNDLE_DIR, repoDir = REPO_DIR } = {}) {
  if (existsSync(join(bundleDir, MANIFEST))) {
    const m = JSON.parse(readFileSync(join(bundleDir, MANIFEST), "utf8"));
    return { root: bundleDir, from: "bundle", commit: m.commit ?? null };
  }
  if (BUNDLE_ENTRIES.every((e) => existsSync(join(repoDir, e)))) return { root: repoDir, from: "repo", commit: null };
  return null;
}

/** Copy the stack files from `root` into `dir`, overwriting them (never root.env). Returns the files. */
export function writeStack(root, dir) {
  const files = listFiles(root);
  for (const f of files) {
    const to = join(dir, f);
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(root, f), to);
  }
  return files;
}
