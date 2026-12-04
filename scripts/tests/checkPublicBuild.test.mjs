// check-public-build.mjs must fail loudly (GET-1588): CLAUDE.md makes it a merge gate, and a
// check that prints BROKEN but exits 0 gates nothing. This breaks one step on purpose (a pnpm
// on PATH that always fails, so `pnpm install` in the copy fails) and requires a non-zero exit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = join(dirname(fileURLToPath(import.meta.url)), '..', 'check-public-build.mjs');

test('a failed step makes check-public-build exit non-zero', { timeout: 300_000 }, () => {
  const bin = mkdtempSync(join(tmpdir(), 'fake-pnpm-'));
  try {
    const pnpm = join(bin, 'pnpm');
    writeFileSync(pnpm, '#!/bin/sh\necho "fake pnpm: refusing on purpose" >&2\nexit 1\n');
    chmodSync(pnpm, 0o755);
    const r = spawnSync(process.execPath, [script], {
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
    });
    const out = `${r.stdout}${r.stderr}`;
    assert.match(out, /✗ pnpm install --frozen-lockfile/);
    assert.match(out, /PUBLIC BUILD BROKEN/);
    assert.notEqual(r.status, 0, `exited ${r.status} after printing BROKEN:\n${out.slice(-2000)}`);
  } finally {
    rmSync(bin, { recursive: true, force: true });
  }
});

// The sibling gate named next to it in CLAUDE.md: a public file that imports hosted/ must fail,
// and so must a cloud/ folder, the layer GET-1722 retired.
const guard = join(dirname(fileURLToPath(import.meta.url)), '..', 'check-hosted-imports.mjs');

test('check-hosted-imports exits non-zero on a public import of hosted code, zero without one', () => {
  const root = mkdtempSync(join(tmpdir(), 'hosted-guard-'));
  try {
    mkdirSync(join(root, 'apps/api/src/hosted'), { recursive: true });
    writeFileSync(join(root, 'apps/api/src/hosted/billing.mjs'), 'export const x = 1;\n');
    writeFileSync(join(root, 'apps/api/src/index.mjs'), "export const y = 2;\n");
    const ok = spawnSync(process.execPath, [guard, '--root', root], { encoding: 'utf8' });
    assert.equal(ok.status, 0, ok.stderr);
    writeFileSync(join(root, 'apps/api/src/index.mjs'), "import { x } from './hosted/billing.mjs';\nexport const y = x;\n");
    const bad = spawnSync(process.execPath, [guard, '--root', root], { encoding: 'utf8' });
    assert.match(bad.stderr, /apps\/api\/src\/index\.mjs imports '\.\/hosted\/billing\.mjs'/);
    assert.equal(bad.status, 1);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('check-hosted-imports fails when a retired cloud/ folder comes back', () => {
  const root = mkdtempSync(join(tmpdir(), 'hosted-guard-'));
  try {
    mkdirSync(join(root, 'apps/worker/src/cloud'), { recursive: true });
    writeFileSync(join(root, 'apps/worker/src/cloud/thing.mjs'), 'export const x = 1;\n');
    const bad = spawnSync(process.execPath, [guard, '--root', root], { encoding: 'utf8' });
    assert.equal(bad.status, 1);
    assert.match(bad.stderr, /apps\/worker\/src\/cloud\/ exists/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
