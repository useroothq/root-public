// Claims are found by prefix with LIKE ('note.%', 'action_item.%'), never by a half-open range such
// as property >= 'note.' AND property < 'note/'. The range only holds under C collation: a
// self-hosted database on en_US.utf8 ignores the punctuation, so it matches nothing (GET-1794,
// GET-1798). claims_ws_property_pattern serves the LIKE under any collation.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('no reader finds claims or observations by a collation-dependent property range', () => {
  let hits = '';
  try {
    hits = execFileSync('git', ['grep', '-n', '-E', "\\.lt\\('property',", '--', 'packages/*/src', 'apps/*/src'], { cwd: root, encoding: 'utf8' });
  } catch (e) { if (e.status !== 1) throw e; }
  assert.equal(hits, '', `use .like('property', '<prefix>%') instead:\n${hits}`);
});
