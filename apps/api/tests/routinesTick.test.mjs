// GET-331, the routines half (open source since GET-1722): the
// worker's routines tick must reach an internal, secret-guarded mount, never one behind user
// auth. The general check — no worker→api call targets a user-authed mount — stays public in
// tests/workerRoutes.test.mjs.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..', '..', '..');
const API_INDEX = join(REPO, 'apps', 'api', 'src', 'index.mjs');
const WORKER_SRC = join(REPO, 'apps', 'worker', 'src');
// The worker's routines tick, wherever in the worker's source it lives.
const walk = (d) => readdirSync(d).flatMap((n) => { const p = join(d, n); return statSync(p).isDirectory() ? (n === 'tests' ? [] : walk(p)) : (/\.m?js$/.test(n) ? [p] : []); });
const workerSources = () => walk(WORKER_SRC).map((f) => readFileSync(f, 'utf8')).join('\n');

test('the routines tick is mounted internally and the worker calls it there', () => {
  const api = readFileSync(API_INDEX, 'utf8');
  assert.match(api, /app\.use\(\s*'\/internal\/routines'/, 'the routines tick must be mounted under /internal');

  const worker = workerSources();
  // Either built inline or handed to runApiTickSafe, which prefixes apiInternalBase() (GET-1722).
  assert.match(worker, /(?:(?:API_URL|apiInternalBase\(\))\}|runApiTickSafe\(\s*')\/internal\/routines\/tick/, 'the worker must call the internal path');
  assert.ok(
    !/(?:(?:API_URL|apiInternalBase\(\))\}|runApiTickSafe\(\s*')\/api\/routines\/tick/.test(worker),
    'the worker still calls /api/routines/tick, which is behind user auth and returns 401',
  );
});

test('the internal routines router guards on the worker secret', () => {
  const src = readFileSync(join(REPO, 'apps', 'api', 'src', 'routes', 'api', 'routines.mjs'), 'utf8');
  assert.match(src, /routinesInternalRouter/, 'an internal router must exist');
  assert.match(src, /x-worker-secret/, 'it must check the shared secret');
  // Unauthenticated by mount means the guard is the only thing standing in front of the agent.
  assert.match(src, /WORKER_SECRET/, 'it must read WORKER_SECRET');
});
