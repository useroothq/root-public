#!/usr/bin/env node
// Root Software Factory deterministic gate (GET-1939).
//
// Runs the exact verification floor before push/merge so broken code never hits main:
//   default: check:brand -> check-hosted-imports -> check-metric-defs -> typecheck -> test -> build
//   --fast:  same minus full build (used by .git/hooks/pre-push for fast feedback)
//   --full:  default + check-public-build.mjs (full open-source export build & boot check)
//
// Escape hatch for WIP draft pushes only: SKIP_FACTORY_GATE=1 git push ...

import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = new Set(process.argv.slice(2));
const fast = args.has('--fast');
const full = args.has('--full');

if (process.env.SKIP_FACTORY_GATE === '1') {
  console.log('[factory-gate] SKIP_FACTORY_GATE=1 set; skipping checks.');
  process.exit(0);
}

const steps = [
  ['check:brand', ['node', 'scripts/check-root-brand.mjs']],
  ['check:hosted-imports', ['node', 'scripts/check-hosted-imports.mjs']],
  ['check:metric-defs', ['node', 'scripts/check-metric-defs.mjs']],
  ['typecheck', ['pnpm', 'typecheck']],
  ['test', ['pnpm', 'test']],
];
if (!fast) steps.push(['build', ['pnpm', 'build']]);
if (full) steps.push(['check:public-build', ['node', 'scripts/check-public-build.mjs']]);

const tAll = Date.now();
for (const [name, cmd] of steps) {
  const t0 = Date.now();
  process.stdout.write(`\n[factory-gate] ▶ ${name}\n`);
  const r = spawnSync(cmd[0], cmd.slice(1), {
    cwd: ROOT,
    stdio: 'inherit',
    env: { ...process.env, CI: 'true' },
  });
  const sec = ((Date.now() - t0) / 1000).toFixed(1);
  if (r.status !== 0) {
    console.error(`\n[factory-gate] ✖ FAILED: ${name} (${sec}s)`);
    process.exit(r.status ?? 1);
  }
  console.log(`[factory-gate] ✓ ${name} (${sec}s)`);
}

console.log(`\n[factory-gate] ✅ All ${steps.length} checks passed in ${((Date.now() - tAll) / 1000).toFixed(1)}s.`);
