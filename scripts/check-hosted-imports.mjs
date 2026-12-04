#!/usr/bin/env node
// Hosted boundary guard (GET-754, GET-1722).
//
// Every feature is open source. Only pricing, billing and running Root Cloud stay private, in the
// apps' and packages' src/hosted/ folders, which the open-source export drops. So public code must
// never import from a hosted folder; it reaches hosted code only through the loaders
// (apps/frontend/src/lib/hosted.ts, apps/{api,worker}/src/lib/hosted.mjs), which check the folder
// exists first. Hosted code may import public code freely.
//
// This fails on:
// - any import/export-from/import()/require() whose target is inside a hosted folder, from a file
//   outside one (including '@useroothq/core/hosted');
// - frontend public code importing @clerk/* (Clerk sign-in is hosted);
// - a src/cloud/ folder anywhere: that layer was emptied by GET-1722. A new feature goes in the
//   public tree; only pricing, billing and Cloud ops go in src/hosted/.
//
// Run: node scripts/check-hosted-imports.mjs [--root <dir>]

import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const argRoot = process.argv.indexOf('--root');
const root = argRoot > -1
  ? resolve(process.argv[argRoot + 1])
  : join(dirname(fileURLToPath(import.meta.url)), '..');

const SRC_EXT = /\.(m?[jt]sx?|cjs)$/;
const FRONTEND_SRC = join(root, 'apps/frontend/src');

// Folders dropped from the open-source export: every hosted/ folder, which keeps only pricing,
// billing and running Root Cloud (GET-1722).
function isHostedPath(p) {
  const rel = relative(root, p).split(sep).join('/');
  return /^(apps|packages)\/[^/]+\/src\/hosted(\/|$)/.test(rel);
}

function sourceFiles() {
  const out = [];
  const walk = (d) => {
    for (const f of readdirSync(d)) {
      if (f === 'node_modules' || f === 'dist') continue;
      const p = join(d, f);
      if (statSync(p).isDirectory()) walk(p);
      else if (SRC_EXT.test(f)) out.push(p);
    }
  };
  for (const base of ['apps', 'packages']) {
    const dir = join(root, base);
    if (!existsSync(dir)) continue;
    for (const pkg of readdirSync(dir)) {
      const src = join(dir, pkg, 'src');
      if (existsSync(src)) walk(src);
    }
  }
  return out;
}

const SPEC = /(?:import|export)\s[^'"`;]*?from\s*['"]([^'"]+)['"]|import\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)|require\(\s*['"]([^'"]+)['"]\s*\)/g;

const violations = [];
let checked = 0;
for (const file of sourceFiles()) {
  if (isHostedPath(file)) continue;
  checked++;
  const src = readFileSync(file, 'utf8');
  const inFrontend = file.startsWith(FRONTEND_SRC + sep);
  for (const m of src.matchAll(SPEC)) {
    const spec = m[1] || m[2] || m[3] || m[4];
    if (!spec) continue;
    let target = null;
    if (spec.startsWith('.')) target = resolve(dirname(file), spec);
    else if (spec.startsWith('@/') && inFrontend) target = join(FRONTEND_SRC, spec.slice(2));
    if ((target && isHostedPath(target)) || /^@useroothq\/core\/hosted(\/|$)/.test(spec)) {
      violations.push(`${relative(root, file)} imports '${spec}' (hosted code)`);
    } else if (inFrontend && /^@clerk\//.test(spec)) {
      violations.push(`${relative(root, file)} imports '${spec}' (Clerk sign-in is hosted; go through lib/hosted.ts)`);
    }
  }
}

// The retired cloud/ layer must not come back (GET-1722).
for (const base of ['apps', 'packages']) {
  const dir = join(root, base);
  if (!existsSync(dir)) continue;
  for (const pkg of readdirSync(dir)) {
    for (const sub of ['src/cloud', 'preview/cloud', 'test/cloud']) {
      if (existsSync(join(dir, pkg, sub))) violations.push(`${base}/${pkg}/${sub}/ exists: the cloud layer is retired (GET-1722). Put features in the public tree and only pricing, billing or Cloud ops in src/hosted/`);
    }
  }
}

if (violations.length) {
  console.error('Hosted boundary broken: the open-source build would break or a retired folder came back:');
  for (const v of violations) console.error(`  ✗ ${v}`);
  console.error('\nPublic code reaches hosted code only through apps/frontend/src/lib/hosted.ts or apps/*/src/lib/hosted.mjs.');
  process.exit(1);
}
console.log(`hosted boundary ok — ${checked} public source files, no imports into hosted/, no cloud/ folder`);
