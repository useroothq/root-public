// Note claims are found by prefix with LIKE 'note.%', never by the range property >= 'note.' AND
// property < 'note/'. The range only holds under C collation: a self-hosted database on en_US.utf8
// ignores the punctuation, so it matches no note at all (GET-1794).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join, dirname } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

test('no reader finds notes with the collation-dependent range', () => {
  let hits = '';
  try {
    hits = execFileSync('git', ['grep', '-n', "lt('property', 'note/')", '--', 'packages/*/src', 'apps/*/src'], { cwd: root, encoding: 'utf8' });
  } catch (e) { if (e.status !== 1) throw e; }
  assert.equal(hits, '', `use .like('property', 'note.%') instead:\n${hits}`);
});
