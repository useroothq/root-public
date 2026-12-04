// A new read can't be missed by default (GET-1060): every GET route has to be accounted for in
// readRouteTable.mjs, and a file marked as book-filtered or whole-workspace has to be.
//
// Run: cd apps/api && node --test tests/readRouteClassification.test.mjs

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { READ_ROUTES } from './readRouteTable.mjs';
import { WHOLE_WORKSPACE_PATHS } from '../src/lib/routeAccess.mjs';

const src = new URL('../src', import.meta.url).pathname;
const walk = (dir) => readdirSync(dir).flatMap((f) => {
  const p = join(dir, f);
  if (statSync(p).isDirectory()) return f === 'tests' ? [] : walk(p);
  return f.endsWith('.mjs') ? [p] : [];
});
const GATE = /viewerVisibleAccountSet|entityVisibleToMember|requestBook|requestOpens|requestOpener|requestUnopenable|openableIds|getVisibilityScope|memberVisibleAccounts|viewerBook|readContextFromReq|viewerReadContext|viewerCtx|visibleTo\(|brainReadContext|refuseTeamQueueToMember/;

test('every GET route is classified, and the count is current', () => {
  for (const path of walk(src)) {
    const text = readFileSync(path, 'utf8');
    const count = (text.match(/\b\w*[rR]outer\.get\(|\bapp\.get\(/g) ?? []).length;
    if (!count) continue;
    const file = relative(src, path);
    assert.ok(READ_ROUTES[file], `${file} serves ${count} GET route(s) and isn't in readRouteTable.mjs`);
    assert.equal(READ_ROUTES[file][1], count, `${file} changed its GET routes: classify the new one, then update the count`);
    if (READ_ROUTES[file][0] === 'own') assert.match(text, /canSeeRoutine|readableContextFiles|canEdit|viewerOf/, `${file} is marked as having its own rule and shows none`);
    if (READ_ROUTES[file][0] === 'book') {
      // The gate is in the file, or in the one lib the table names, which the file must import.
      const lib = READ_ROUTES[file][2];
      if (lib) assert.ok(text.includes(lib.split('/').pop()), `${file} names ${lib} as its gate and doesn't import it`);
      assert.match(lib ? readFileSync(join(src, lib), 'utf8') : text, GATE, `${file} is marked book-filtered and has no gate`);
    }
  }
});

test('a whole-workspace file points at a path auth actually refuses', () => {
  for (const [file, [kind]] of Object.entries(READ_ROUTES)) {
    if (kind.startsWith('/')) assert.ok(WHOLE_WORKSPACE_PATHS.includes(kind), `${file}: ${kind}`);
  }
});
