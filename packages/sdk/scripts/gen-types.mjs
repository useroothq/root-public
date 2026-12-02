#!/usr/bin/env node
// src/schema.ts from the OpenAPI spec (apps/api/openapi/v2.yaml), with openapi-typescript at a pinned
// version. Run after changing the spec, and commit both:
//
//   node scripts/gen-types.mjs           write src/schema.ts
//   node scripts/gen-types.mjs --check   fail if src/schema.ts is not what the spec generates
//
// The generator runs through npx rather than as a devDependency so the workspace lockfile stays
// untouched by it. The header records the spec's sha256, which the offline unit tests compare
// against the spec on disk, so a stale schema.ts fails `npm test` even without the network.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const GENERATOR = 'openapi-typescript@7.13.0';
const here = dirname(fileURLToPath(import.meta.url));
const SPEC = join(here, '../../../apps/api/openapi/v2.yaml');
const OUT = join(here, '../src/schema.ts');

const specHash = createHash('sha256').update(readFileSync(SPEC)).digest('hex');
const tmp = mkdtempSync(join(tmpdir(), 'root-sdk-gen-'));
try {
  const raw = join(tmp, 'schema.ts');
  execFileSync('npx', ['--yes', GENERATOR, SPEC, '--output', raw, '--root-types', '--alphabetize'], { stdio: ['ignore', 'ignore', 'inherit'] });
  const body = readFileSync(raw, 'utf8');
  const out = [
    '// Generated from apps/api/openapi/v2.yaml by scripts/gen-types.mjs. Do not edit by hand.',
    `// generator: ${GENERATOR}`,
    `// spec-sha256: ${specHash}`,
    '',
    body,
  ].join('\n');
  if (process.argv.includes('--check')) {
    const current = readFileSync(OUT, 'utf8');
    if (current !== out) {
      console.error('src/schema.ts is stale: run `node scripts/gen-types.mjs` in packages/sdk and commit it.');
      process.exit(1);
    }
    console.log('src/schema.ts is current.');
  } else {
    writeFileSync(OUT, out);
    console.log(`wrote src/schema.ts (spec ${specHash.slice(0, 12)})`);
  }
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
